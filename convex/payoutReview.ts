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
import {
  attemptHistory,
  checkPayout,
  currentRecipient,
  requeueForRetry,
  retryBlocker,
} from "./payouts";

/** Most payouts shown per status. */
const MAX_ROWS = 50;
/** `count` stops there. */
const MAX_COUNT = 200;
/** Each check costs a few NabooPay requests, and NabooPay allows 100 per minute and endpoint. */
const CHECKS_PER_MODERATOR = { max: 10, windowMs: 60_000 };
const CHECKS_OVERALL = { max: 20, windowMs: 60_000 };
const MAX_REASON = 500;

/** Statuses a moderator can check. `queued` and `sending` belong to the worker. */
const CHECKABLE: ReadonlySet<PayoutStatus> = new Set(["unknown", "pending_review", "failed"]);

function byStatus(ctx: QueryCtx, status: PayoutStatus, max: number) {
  return ctx.db
    .query("payouts")
    .withIndex("by_status_created", (q) => q.eq("status", status))
    .take(max);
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
  const attempts = await attemptHistory(ctx, payout);
  const to = await currentRecipient(ctx, payout);
  const blocker = await retryBlocker(ctx, payout);
  const lastStart = attempts.at(-1)?.startedAt;
  return {
    id: payout._id,
    kind: payout.kind,
    status: payout.status,
    amount: payout.amount,
    method: payout.method,
    phone: maskPhone(payout.phone),
    recipient: payout.name,
    target: {
      method: to.method,
      phone: maskPhone(to.phone),
      recipient: to.name,
      // Once paid, there is no next send to announce.
      changed:
        payout.status !== "completed" && (to.phone !== payout.phone || to.method !== payout.method),
      version: to.version,
    },
    ...(await subjectOf(ctx, payout)),
    createdAt: payout.createdAt,
    orderId: payout.providerOrderId ?? null,
    strayOrderId: payout.strayOrderId ?? null,
    lastCheck:
      payout.lastCheckAt && payout.lastCheckVerdict
        ? { at: payout.lastCheckAt, verdict: payout.lastCheckVerdict }
        : null,
    attempts: attempts.map((a) => ({
      number: a.number,
      at: a.startedAt,
      outcome: a.outcome,
      orderId: a.orderId ?? null,
      method: a.method,
      phone: maskPhone(a.phone),
    })),
    retryBlocker: blocker,
    // The client counts down with it: a query does not run again just because time passes.
    retryAt: blocker === "too_soon" && lastStart ? lastStart + RETRY_DELAY_MS : null,
  };
}

/** Payouts that need attention, oldest first, the worker's queue, and possible double payments. */
export const list = query({
  args: {},
  handler: async (ctx): Promise<PayoutReviewList> => {
    await requireRole(ctx, "moderator");
    const read = async (statuses: PayoutStatus[]) => {
      const pages = await Promise.all(statuses.map((s) => byStatus(ctx, s, MAX_ROWS + 1)));
      return {
        rows: pages.flatMap((page) => page.slice(0, MAX_ROWS)),
        truncated: pages.some((page) => page.length > MAX_ROWS),
      };
    };
    const toReview = await read(["failed", "unknown", "pending_review"]);
    const inQueue = await read(["sending", "queued"]);
    const reported = await ctx.db
      .query("payouts")
      .withIndex("by_duplicate", (q) => q.gt("duplicateAt", 0))
      .order("desc")
      .take(MAX_ROWS);
    // One not completed yet is in the lists above.
    const duplicates = reported.filter((p) => p.status === "completed");
    return {
      duplicates: await Promise.all(duplicates.map((p) => toItem(ctx, p))),
      toReview: await Promise.all(toReview.rows.map((p) => toItem(ctx, p))),
      inQueue: await Promise.all(inQueue.rows.map((p) => toItem(ctx, p))),
      truncated: toReview.truncated || inQueue.truncated,
    };
  },
});

/** How many payouts need attention, for the link on the queues page (capped per status). */
export const count = query({
  args: {},
  handler: async (ctx): Promise<number> => {
    await requireRole(ctx, "moderator");
    const rows = await Promise.all([
      byStatus(ctx, "failed", MAX_COUNT),
      byStatus(ctx, "unknown", MAX_COUNT),
      byStatus(ctx, "pending_review", MAX_COUNT),
    ]);
    return rows.reduce((sum, list) => sum + list.length, 0);
  },
});

/**
 * Throws the French reason why a payout cannot be retried, if there is one. `target` is the version of
 * the recipient the moderator saw: they must confirm again if it is no longer the one to be paid.
 */
async function assertRetryable(
  ctx: QueryCtx,
  payout: Doc<"payouts">,
  target: string,
): Promise<void> {
  const blocker = await retryBlocker(ctx, payout);
  if (blocker) throw appError("CONFLICT", fr.payoutReview.blockers[blocker]);
  if ((await currentRecipient(ctx, payout)).version !== target) {
    throw appError("CONFLICT", fr.payoutReview.targetOutdated);
  }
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
  args: {
    payoutId: v.id("payouts"),
    retry: v.optional(v.object({ reason: v.string(), target: v.string() })),
  },
  handler: async (ctx, { payoutId, retry }): Promise<Id<"users">> => {
    const { user } = await requireRole(ctx, "moderator");
    const payout = await loadPayout(ctx, payoutId);
    if (retry) {
      cleanReason(retry.reason);
      await assertRetryable(ctx, payout, retry.target);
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
  args: { payoutId: v.id("payouts"), reason: v.string(), target: v.string() },
  handler: async (ctx, { payoutId, reason, target }): Promise<void> => {
    const { user } = await requireRole(ctx, "moderator");
    const payout = await loadPayout(ctx, payoutId);
    await assertRetryable(ctx, payout, target);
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
  args: {
    payoutId: v.id("payouts"),
    reason: v.string(),
    /** `target.version` of the item the moderator confirmed. */
    target: v.string(),
  },
  handler: async (
    ctx,
    { payoutId, reason, target },
  ): Promise<{ retried: boolean; verdict: PayoutVerdict }> => {
    const actorId = await ctx.runMutation(internal.payoutReview.begin, {
      payoutId,
      retry: { reason, target },
    });
    const { verdict } = await checkPayout(ctx, payoutId, "moderator", actorId);
    if (verdict !== "not_paid") return { retried: false, verdict };
    await ctx.runMutation(internal.payoutReview.confirmRetry, { payoutId, reason, target });
    return { retried: true, verdict };
  },
});
