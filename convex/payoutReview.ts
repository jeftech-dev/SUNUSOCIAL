// The moderators' payout screen (DT-4, PARCOURS G10): payouts that did not complete, with
// "Vérifier" (asks NabooPay, sends nothing) and "Relancer" (back through the single worker, only
// when every earlier attempt is proven unpaid). Amount and recipient always come from the database.

import { v } from "convex/values";

import { RETRY_DELAY_MS } from "../lib/payoutEvidence";
import { fr } from "../lib/strings.fr";
import type { PayoutReviewItem, PayoutReviewList, PayoutStatus, PayoutVerdict } from "../lib/types";
import { maskPhone } from "../lib/validation";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import {
  action,
  internalMutation,
  type MutationCtx,
  query,
  type QueryCtx,
} from "./_generated/server";
import { appError } from "./lib/errors";
import { requireRole } from "./lib/guards";
import { hitRateLimit } from "./lib/rateLimit";
import { checkPayout, currentRecipient, requeueForRetry, retryBlocker } from "./payouts";

/** Most payouts shown per status. */
const MAX_ROWS = 50;
/** Each check costs a few NabooPay requests, and NabooPay allows 100 per minute and endpoint. */
const CHECKS_PER_MODERATOR = { max: 10, windowMs: 60_000 };
const CHECKS_OVERALL = { max: 20, windowMs: 60_000 };
const MAX_REASON = 500;

/** Statuses a moderator can check. `queued` and `sending` belong to the worker. */
const CHECKABLE: ReadonlySet<PayoutStatus> = new Set(["unknown", "pending_review", "failed"]);

function byStatus(ctx: QueryCtx, status: PayoutStatus) {
  return ctx.db
    .query("payouts")
    .withIndex("by_status_created", (q) => q.eq("status", status))
    .take(MAX_ROWS);
}

/** The cause a payout is about, and whether its structure is suspended (shown, not blocking). */
async function subjectOf(ctx: QueryCtx, payout: Doc<"payouts">) {
  let causeId = payout.kind === "release" ? ctx.db.normalizeId("causes", payout.targetId) : null;
  if (payout.kind === "refund") {
    const donationId = ctx.db.normalizeId("donations", payout.targetId);
    causeId = (donationId && (await ctx.db.get(donationId))?.causeId) ?? null;
  }
  const cause = causeId && (await ctx.db.get(causeId));
  const structure = cause && (await ctx.db.get(cause.structureId));
  return {
    cause: cause?.title ?? "",
    structureSuspended: payout.kind === "release" && structure?.suspendedAt !== undefined,
  };
}

async function toItem(ctx: QueryCtx, payout: Doc<"payouts">): Promise<PayoutReviewItem> {
  const attempts = await ctx.db
    .query("payoutAttempts")
    .withIndex("by_payout", (q) => q.eq("payoutId", payout._id))
    .collect();
  const to = await currentRecipient(ctx, payout);
  const blocker = await retryBlocker(ctx, payout);
  const lastStart = attempts.at(-1)?.startedAt;
  return {
    id: payout._id,
    kind: payout.kind,
    status: payout.status,
    amount: payout.amount,
    method: to.method,
    phone: maskPhone(to.phone),
    recipient: to.name,
    recipientChanged: to.phone !== payout.phone || to.method !== payout.method,
    ...(await subjectOf(ctx, payout)),
    createdAt: payout.createdAt,
    orderId: payout.providerOrderId ?? null,
    lastCheck:
      payout.lastCheckAt && payout.lastCheckVerdict
        ? { at: payout.lastCheckAt, verdict: payout.lastCheckVerdict }
        : null,
    attempts: attempts.map((a) => ({
      number: a.number,
      at: a.startedAt,
      outcome: a.outcome,
      orderId: a.orderId ?? null,
    })),
    retryBlocker: blocker,
    // The client counts down with it: a query does not run again just because time passes.
    retryAt: blocker === "too_soon" && lastStart ? lastStart + RETRY_DELAY_MS : null,
  };
}

/** Payouts that need attention, oldest first, and those waiting in the worker's queue. */
export const list = query({
  args: {},
  handler: async (ctx): Promise<PayoutReviewList> => {
    await requireRole(ctx, "moderator");
    const toReview = (
      await Promise.all([
        byStatus(ctx, "failed"),
        byStatus(ctx, "unknown"),
        byStatus(ctx, "pending_review"),
      ])
    ).flat();
    const inQueue = (await Promise.all([byStatus(ctx, "sending"), byStatus(ctx, "queued")])).flat();
    return {
      toReview: await Promise.all(toReview.map((p) => toItem(ctx, p))),
      inQueue: await Promise.all(inQueue.map((p) => toItem(ctx, p))),
    };
  },
});

/** How many payouts need attention, for the link on the queues page (capped per status). */
export const count = query({
  args: {},
  handler: async (ctx): Promise<number> => {
    await requireRole(ctx, "moderator");
    const rows = await Promise.all([
      byStatus(ctx, "failed"),
      byStatus(ctx, "unknown"),
      byStatus(ctx, "pending_review"),
    ]);
    return rows.reduce((sum, list) => sum + list.length, 0);
  },
});

/** Throws the French reason why a payout cannot be retried, if there is one. */
async function assertRetryable(ctx: QueryCtx, payout: Doc<"payouts">): Promise<void> {
  const blocker = await retryBlocker(ctx, payout);
  if (blocker) throw appError("CONFLICT", fr.payoutReview.blockers[blocker]);
}

function cleanReason(reason: string): string {
  const trimmed = reason.trim();
  if (!trimmed) throw appError("VALIDATION", fr.payoutReview.reasonRequired, "reason");
  return trimmed.slice(0, MAX_REASON);
}

async function loadPayout(ctx: MutationCtx, payoutId: Id<"payouts">): Promise<Doc<"payouts">> {
  const payout = await ctx.db.get(payoutId);
  if (!payout) throw appError("NOT_FOUND", fr.payoutReview.notFound);
  return payout;
}

/** Role, state and rate checks before NabooPay is called. Returns the moderator's id. */
export const begin = internalMutation({
  args: { payoutId: v.id("payouts"), retryReason: v.optional(v.string()) },
  handler: async (ctx, { payoutId, retryReason }): Promise<Id<"users">> => {
    const { user } = await requireRole(ctx, "moderator");
    const payout = await loadPayout(ctx, payoutId);
    if (retryReason !== undefined) {
      cleanReason(retryReason);
      await assertRetryable(ctx, payout);
    } else if (!CHECKABLE.has(payout.status)) {
      throw appError("CONFLICT", fr.payoutReview.notCheckable);
    }
    const own = await hitRateLimit(ctx, `payout_check:${user._id}`, CHECKS_PER_MODERATOR);
    if (!own.ok) throw appError("RATE_LIMITED", fr.errors.rateLimited);
    const all = await hitRateLimit(ctx, "payout_check", CHECKS_OVERALL);
    if (!all.ok) throw appError("RATE_LIMITED", fr.errors.rateLimited);
    return user._id;
  },
});

/** Queues the retry. Everything is checked again here, in the transaction that queues it. */
export const confirmRetry = internalMutation({
  args: { payoutId: v.id("payouts"), reason: v.string() },
  handler: async (ctx, { payoutId, reason }): Promise<void> => {
    const { user } = await requireRole(ctx, "moderator");
    const payout = await loadPayout(ctx, payoutId);
    await assertRetryable(ctx, payout);
    await requeueForRetry(ctx, payout, { actorId: user._id, reason: cleanReason(reason) });
  },
});

/** Asks NabooPay for the real state of a payout and records it. Never sends money. */
export const recheck = action({
  args: { payoutId: v.id("payouts") },
  handler: async (ctx, { payoutId }): Promise<{ verdict: PayoutVerdict }> => {
    const actorId = await ctx.runMutation(internal.payoutReview.begin, { payoutId });
    const { verdict } = await checkPayout(ctx, payoutId, "moderator", actorId);
    return { verdict };
  },
});

/**
 * Checks a failed payout with NabooPay and, only when it is proven unpaid, puts it back in the
 * worker's queue. Any other verdict is recorded and returned without a retry.
 */
export const retry = action({
  args: { payoutId: v.id("payouts"), reason: v.string() },
  handler: async (
    ctx,
    { payoutId, reason },
  ): Promise<{ retried: boolean; verdict: PayoutVerdict }> => {
    const actorId = await ctx.runMutation(internal.payoutReview.begin, {
      payoutId,
      retryReason: reason,
    });
    const { verdict } = await checkPayout(ctx, payoutId, "moderator", actorId);
    if (verdict !== "not_paid") return { retried: false, verdict };
    await ctx.runMutation(internal.payoutReview.confirmRetry, { payoutId, reason });
    return { retried: true, verdict };
  },
});
