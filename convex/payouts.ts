// The single-flight payout worker (DT-4). Every outgoing transfer — a cause release, a deletion
// payout or a refund — goes through the `payouts` table and is processed one at a time, because
// NabooPay allows only one payout per organisation at a time (a `409` otherwise).
//
// Implementation note (deviation from DT-4's letter, see docs/DECISIONS.md DT-4): the "one at a
// time" guarantee is a cron-driven single-flight claim on `payouts.by_status_created`, not
// `@convex-dev/workpool`. `claimNext` refuses to start a payout while another is `sending`, so
// concurrent cron ticks never run two payouts at once, and the whole path stays testable with
// `convex-test` (no Convex component, no live backend).
//
// Golden rule: after a timeout or 5xx we NEVER resend; we mark the row `unknown` and reconcile. A
// second request only ever leaves after a moderator's retry (or a 409), and only when every earlier
// one is proven unpaid: see `checkWithProvider` and lib/payoutEvidence.ts.

import { type Infer, v } from "convex/values";

import { DAY_MS, loadConfig } from "../lib/config";
import { formatFCFA } from "../lib/money";
import {
  type AttemptFacts,
  ATTEMPT_WINDOW_MS,
  CLOCK_SKEW_MS,
  hasUnexplainedPayout,
  isDeadStatus,
  isProvenUnpaid,
  isRefusal,
  matchAttempt,
  RETRY_DELAY_MS,
} from "../lib/payoutEvidence";
import { getPaymentProvider } from "../lib/providers";
import { PaymentProviderError, type PayoutListItem } from "../lib/providers/types";
import { fr } from "../lib/strings.fr";
import type {
  Method,
  PayoutAttemptOutcome,
  PayoutRetryBlocker,
  PayoutStatus,
  PayoutVerdict,
} from "../lib/types";
import { maskPhone } from "../lib/validation";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import {
  type ActionCtx,
  internalAction,
  internalMutation,
  internalQuery,
  type MutationCtx,
  type QueryCtx,
} from "./_generated/server";
import { logAudit } from "./audit";
import { notifyUser } from "./notify";
import { methodV, payoutKindV, payoutStatusV, payoutVerdictV } from "./validators";

/** Most payouts to drain in a single cron tick, to stay well under NabooPay's rate limit. */
const DRAIN_BATCH = 10;
/** 409 answers in a row before a payout is failed for manual handling. */
const MAX_PAYOUT_ATTEMPTS = 5;
/** Most `unknown` or `pending_review` payouts checked per cron run. */
const CHECK_BATCH = 50;
/** An `unknown` payout still unproven after this long is reported to the moderators, once. */
const UNRESOLVED_ALERT_AFTER_MS = 10 * 60 * 1000;
/** Longer than the 10 minutes an action can live: the worker that claimed the row is dead. */
const STALE_CLAIM_MS = 15 * 60 * 1000;
/** The moderators' payout screen (moderation host). */
const PAYOUTS_PAGE = "/versements";
/** Throttle on the short-balance moderator alert, so a persistently low balance does not spam it. */
const BALANCE_ALERT_THROTTLE_MS = 60 * 60 * 1000;

// ---------------------------------------------------------------------------
// Enqueue (called directly, in the caller's transaction, by releaseCause / decide* mutations)
// ---------------------------------------------------------------------------

export interface EnqueueArgs {
  kind: Doc<"payouts">["kind"];
  /** Cause id (release / deletion payout) or donation id (refund). */
  targetId: string;
  amount: number;
  method: Doc<"payouts">["method"];
  phone: string;
  name: string;
}

/**
 * Inserts a `queued` payout. Call this from within a mutation (same transaction as the state change
 * that triggers the payout) so enqueuing is atomic with it.
 */
export async function enqueuePayout(ctx: MutationCtx, args: EnqueueArgs): Promise<Id<"payouts">> {
  const payoutId = await ctx.db.insert("payouts", {
    ...args,
    status: "queued",
    attempts: 0,
    createdAt: Date.now(),
  });
  await logAudit(ctx, {
    action: "payout.enqueue",
    targetTable: "payouts",
    targetId: payoutId,
    details: { kind: args.kind, amount: args.amount, target: args.targetId },
  });
  return payoutId;
}

/**
 * Whether a donation's net belongs in a release to its structure: still held, not flagged for a
 * late refund, and no refund payout queued for it. Every release sum and completion goes through it,
 * so a donation being refunded can never also be paid to the structure.
 */
export function isReleasable(donation: Doc<"donations">): boolean {
  return (
    donation.status === "held" &&
    donation.lateRefundFlaggedAt === undefined &&
    donation.refundQueuedAt === undefined
  );
}

/**
 * Queues a refund payout of a donation's net to `to` and marks the donation `refundQueuedAt`, in the
 * caller's transaction, so no release can include it while the refund is in flight.
 */
export async function enqueueDonationRefund(
  ctx: MutationCtx,
  donation: Doc<"donations">,
  to: { phone: string; name: string },
): Promise<Id<"payouts">> {
  const payoutId = await enqueuePayout(ctx, {
    kind: "refund",
    targetId: donation._id,
    amount: donation.net,
    method: donation.paidMethod ?? donation.method,
    phone: to.phone,
    name: to.name,
  });
  await ctx.db.patch(donation._id, { refundQueuedAt: Date.now() });
  return payoutId;
}

/** Thin internal wrapper around `enqueuePayout`, for callers that are not already in a mutation. */
export const enqueue = internalMutation({
  args: {
    kind: payoutKindV,
    targetId: v.string(),
    amount: v.number(),
    method: methodV,
    phone: v.string(),
    name: v.string(),
  },
  handler: async (ctx, args): Promise<{ payoutId: Id<"payouts"> }> => {
    return { payoutId: await enqueuePayout(ctx, args) };
  },
});

// ---------------------------------------------------------------------------
// Completion handlers (run inside the mutation that marks a payout completed)
// ---------------------------------------------------------------------------

async function structureUser(
  ctx: MutationCtx,
  structureId: Id<"structures">,
): Promise<Doc<"users"> | null> {
  return await ctx.db
    .query("users")
    .withIndex("by_structure", (q) => q.eq("structureId", structureId))
    .first();
}

/** A release / deletion payout reached the structure: free the donations and open the proof deadline. */
async function completeRelease(ctx: MutationCtx, payout: Doc<"payouts">): Promise<void> {
  const causeId = ctx.db.normalizeId("causes", payout.targetId);
  if (!causeId) {
    console.error(`release payout ${payout._id} has a non-cause targetId ${payout.targetId}`);
    return;
  }
  const cause = await ctx.db.get(causeId);
  if (!cause) return;

  const donations = await ctx.db
    .query("donations")
    .withIndex("by_cause", (q) => q.eq("causeId", causeId))
    .collect();
  for (const d of donations) {
    // Late-flagged or refund-queued donations go back to the donor, not to the structure: leave
    // them `held` for their refund (they were also excluded from the payout amount).
    if (isReleasable(d)) {
      await ctx.db.patch(d._id, { status: "released" });
    }
  }

  // Proof deadline (DT-25): one per cause, due PROOF_DUE_DAYS after funds reach the structure.
  const existing = await ctx.db
    .query("proofDeadlines")
    .withIndex("by_cause", (q) => q.eq("causeId", causeId))
    .unique();
  const { proofDueDays } = loadConfig(process.env);
  if (!existing) {
    await ctx.db.insert("proofDeadlines", {
      causeId,
      structureId: cause.structureId,
      reason: cause.status === "deleted" ? "deletion_payout" : "release",
      dueAt: Date.now() + proofDueDays * DAY_MS,
      enforced: true,
    });
  }
  await logAudit(ctx, {
    action: "funds.release",
    targetTable: "causes",
    targetId: causeId,
    details: {
      payoutId: payout._id,
      amount: payout.amount,
      orderId: payout.providerOrderId ?? null,
    },
  });
  const responsible = await structureUser(ctx, cause.structureId);
  if (responsible) {
    await notifyUser(ctx, {
      userId: responsible._id,
      kind: "funds_released",
      title: fr.notifications.fundsReleasedTitle,
      body: fr.notifications.fundsReleasedBody(
        cause.title,
        formatFCFA(payout.amount),
        proofDueDays,
      ),
      link: "/structure",
      sms: fr.sms.fundsReleased(cause.title, formatFCFA(payout.amount), proofDueDays),
    });
  }
}

/** A refund payout reached the donor: mark the donation refunded and close its request, if any. */
async function completeRefund(ctx: MutationCtx, payout: Doc<"payouts">): Promise<void> {
  const donationId = ctx.db.normalizeId("donations", payout.targetId);
  if (!donationId) {
    console.error(`refund payout ${payout._id} has a non-donation targetId ${payout.targetId}`);
    return;
  }
  const donation = await ctx.db.get(donationId);
  if (!donation) return;
  if (donation.status !== "refunded") await ctx.db.patch(donationId, { status: "refunded" });
  const request = await ctx.db
    .query("refundRequests")
    .withIndex("by_donation", (q) => q.eq("donationId", donationId))
    .unique();
  if (request && request.status !== "refunded") {
    await ctx.db.patch(request._id, {
      status: "refunded",
      refundAmount: payout.amount,
      payoutId: payout._id,
    });
  }
  await logAudit(ctx, {
    action: "funds.refund",
    targetTable: "donations",
    targetId: donationId,
    details: {
      payoutId: payout._id,
      amount: payout.amount,
      orderId: payout.providerOrderId ?? null,
    },
  });
}

async function runCompletion(ctx: MutationCtx, payout: Doc<"payouts">): Promise<void> {
  if (payout.kind === "release") await completeRelease(ctx, payout);
  else await completeRefund(ctx, payout);
}

// ---------------------------------------------------------------------------
// Moderator alerting (short balance, failed payout)
// ---------------------------------------------------------------------------

export async function alertModerators(
  ctx: MutationCtx,
  detail: string,
  link = "/file",
): Promise<void> {
  const moderators = await ctx.db
    .query("users")
    .withIndex("by_role", (q) => q.eq("role", "moderator"))
    .collect();
  for (const m of moderators) {
    await notifyUser(ctx, {
      userId: m._id,
      kind: "payout_alert",
      title: fr.notifications.payoutAlertTitle,
      body: fr.notifications.payoutAlertBody(detail),
      link,
    });
  }
}

// ---------------------------------------------------------------------------
// Attempts — one row per request sent to NabooPay, so every earlier try stays traceable
// ---------------------------------------------------------------------------

type Attempt = Doc<"payoutAttempts">;

async function attemptsOf(ctx: QueryCtx, payoutId: Id<"payouts">): Promise<Attempt[]> {
  return await ctx.db
    .query("payoutAttempts")
    .withIndex("by_payout", (q) => q.eq("payoutId", payoutId))
    .collect();
}

/**
 * The attempt of a payout that was sent before the history existed, or null when nothing says that
 * it was ever sent. Without an order id its outcome is unknown, whatever the row's status.
 */
function legacyAttempt(payout: Doc<"payouts">): Omit<Attempt, "_id" | "_creationTime"> | null {
  const orderId = payout.providerOrderId;
  const untouched = payout.status === "queued" && payout.attempts === 0;
  const claimedNow = payout.status === "sending" && payout.claimedAt !== undefined;
  if (!orderId && (untouched || (claimedNow && payout.attempts === 0))) return null;
  return {
    payoutId: payout._id,
    number: 1,
    amount: payout.amount,
    method: payout.method,
    phone: payout.phone,
    startedAt: payout.createdAt,
    outcome: !orderId
      ? "unknown"
      : payout.status === "completed"
        ? "completed"
        : payout.status === "failed"
          ? "failed"
          : "pending",
    orderId,
    error: payout.error,
    legacy: true,
  };
}

/** The attempts of a payout, writing down the legacy one first when there is no history. */
async function ensureAttempts(ctx: MutationCtx, payout: Doc<"payouts">): Promise<Attempt[]> {
  const attempts = await attemptsOf(ctx, payout._id);
  const legacy = attempts.length === 0 ? legacyAttempt(payout) : null;
  if (!legacy) return attempts;
  await ctx.db.insert("payoutAttempts", legacy);
  return await attemptsOf(ctx, payout._id);
}

/** Records the outcome of the request in flight, if there is one. */
async function closeAttempt(
  ctx: MutationCtx,
  payoutId: Id<"payouts">,
  result: { outcome: PayoutAttemptOutcome; orderId?: string; error?: string },
): Promise<void> {
  const last = (await attemptsOf(ctx, payoutId)).at(-1);
  if (last?.outcome !== "sending") return;
  await ctx.db.patch(last._id, { ...result, endedAt: Date.now() });
}

// ---------------------------------------------------------------------------
// Retry rules shared by the worker, the moderators' screen and the retry action
// ---------------------------------------------------------------------------

/**
 * Who a payout must be sent to now. A release always goes to the structure's currently approved
 * account and waits while a change is pending (DT-5); a refund keeps the number the donor proved.
 */
export async function currentRecipient(
  ctx: QueryCtx,
  payout: Doc<"payouts">,
): Promise<{
  method: Method;
  phone: string;
  name: string;
  changePending: boolean;
}> {
  const kept = { method: payout.method, phone: payout.phone, name: payout.name };
  if (payout.kind !== "release") return { ...kept, changePending: false };
  const causeId = ctx.db.normalizeId("causes", payout.targetId);
  const cause = causeId && (await ctx.db.get(causeId));
  const structure = cause && (await ctx.db.get(cause.structureId));
  if (!structure?.payout) return { ...kept, changePending: false };
  return {
    method: structure.payout.method,
    phone: structure.payout.accountNumber,
    name: structure.payout.holderName,
    changePending: structure.payoutPending !== undefined,
  };
}

/** Whether the ledger still owes exactly this payout: same donations held, same net amount. */
async function isStillOwed(ctx: QueryCtx, payout: Doc<"payouts">): Promise<boolean> {
  if (payout.kind === "refund") {
    const donationId = ctx.db.normalizeId("donations", payout.targetId);
    const donation = donationId && (await ctx.db.get(donationId));
    return donation?.status === "held" && donation.net === payout.amount;
  }
  const causeId = ctx.db.normalizeId("causes", payout.targetId);
  const cause = causeId && (await ctx.db.get(causeId));
  if (!cause || (cause.releasePayoutId && cause.releasePayoutId !== payout._id)) return false;
  const donations = await ctx.db
    .query("donations")
    .withIndex("by_cause", (q) => q.eq("causeId", cause._id))
    .collect();
  return donations.filter(isReleasable).reduce((sum, d) => sum + d.net, 0) === payout.amount;
}

/**
 * Why this payout cannot be retried, from what we recorded, or null. NabooPay is still asked again
 * before the retry is accepted, and once more just before the money is sent.
 */
export async function retryBlocker(
  ctx: QueryCtx,
  payout: Doc<"payouts">,
): Promise<PayoutRetryBlocker | null> {
  if (payout.status !== "failed") return "not_failed";
  const stored = await attemptsOf(ctx, payout._id);
  const legacy = stored.length === 0 ? legacyAttempt(payout) : null;
  const attempts = legacy ? [legacy] : stored;
  if (attempts.length === 0 || !attempts.every(isProvenUnpaid)) return "not_proven";
  if (!(await isStillOwed(ctx, payout))) return "not_owed";
  if ((await currentRecipient(ctx, payout)).changePending) return "account_change_pending";
  const lastStart = Math.max(...attempts.map((a) => (a.legacy ? 0 : a.startedAt)));
  if (Date.now() - lastStart < RETRY_DELAY_MS) return "too_soon";
  return null;
}

// ---------------------------------------------------------------------------
// Claim + outcome mutations (each leaves the row in a non-`sending` state)
// ---------------------------------------------------------------------------

export type ClaimedPayout = {
  payoutId: Id<"payouts">;
  kind: Doc<"payouts">["kind"];
  amount: number;
  /** An earlier request may have reached NabooPay: prove that it did not pay before sending. */
  mustVerify: boolean;
};

/**
 * Single-flight claim: nothing while a payout is `sending`, else the oldest `queued` → `sending`.
 * `exclude` holds payouts already skipped this tick (e.g. under-funded), so the worker can reach
 * smaller payouts behind them instead of re-claiming the same head row every time.
 */
export const claimNext = internalMutation({
  args: { exclude: v.optional(v.array(v.id("payouts"))) },
  handler: async (ctx, { exclude }): Promise<ClaimedPayout | null> => {
    const sending = await ctx.db
      .query("payouts")
      .withIndex("by_status_created", (q) => q.eq("status", "sending"))
      .first();
    if (sending) return null;
    const skip = new Set(exclude ?? []);
    const queued = await ctx.db
      .query("payouts")
      .withIndex("by_status_created", (q) => q.eq("status", "queued"))
      .take(DRAIN_BATCH + skip.size);
    const next = queued.find((p) => !skip.has(p._id));
    if (!next) return null;
    const attempts = await ensureAttempts(ctx, next);
    await ctx.db.patch(next._id, { status: "sending", claimedAt: Date.now() });
    return {
      payoutId: next._id,
      kind: next.kind,
      amount: next.amount,
      mustVerify: attempts.some((a) => a.outcome !== "conflict"),
    };
  },
});

/**
 * The last step before the money leaves: writes the attempt down and returns the recipient, or null
 * (row back in the queue) while the structure's payout account is being changed.
 */
export const startAttempt = internalMutation({
  args: { payoutId: v.id("payouts") },
  handler: async (
    ctx,
    { payoutId },
  ): Promise<{ method: Method; phone: string; name: string } | null> => {
    const payout = await ctx.db.get(payoutId);
    if (!payout || payout.status !== "sending") return null;
    const { changePending, ...to } = await currentRecipient(ctx, payout);
    if (changePending) {
      await ctx.db.patch(payoutId, { status: "queued" });
      return null;
    }
    const last = (await attemptsOf(ctx, payoutId)).at(-1);
    if (last?.outcome === "sending") return null; // never two requests in flight for one payout
    if (to.phone !== payout.phone || to.method !== payout.method) {
      await logAudit(ctx, {
        action: "payout.recipient_updated",
        targetTable: "payouts",
        targetId: payoutId,
        details: { from: maskPhone(payout.phone), to: maskPhone(to.phone), method: to.method },
      });
    }
    await ctx.db.patch(payoutId, to);
    await ctx.db.insert("payoutAttempts", {
      payoutId,
      number: (last?.number ?? 0) + 1,
      amount: payout.amount,
      method: to.method,
      phone: to.phone,
      startedAt: Date.now(),
      outcome: "sending",
    });
    return to;
  },
});

/** Marks a payout completed and settles the ledger, once. */
async function settleCompleted(
  ctx: MutationCtx,
  payout: Doc<"payouts">,
  orderId: string,
): Promise<void> {
  if (payout.status === "completed") {
    if (payout.providerOrderId === orderId) return;
    // Two NabooPay orders paid the same payout. The ledger is settled once; a person must act.
    await logAudit(ctx, {
      action: "payout.duplicate",
      targetTable: "payouts",
      targetId: payout._id,
      details: { orderId, settledOrderId: payout.providerOrderId ?? null },
    });
    await alertModerators(
      ctx,
      fr.notifications.payoutDuplicateDetail(payout._id, orderId),
      PAYOUTS_PAGE,
    );
    return;
  }
  await ctx.db.patch(payout._id, {
    status: "completed",
    providerOrderId: orderId,
    completedAt: Date.now(),
    error: undefined,
  });
  await runCompletion(ctx, { ...payout, status: "completed", providerOrderId: orderId });
  await logAudit(ctx, {
    action: "payout.completed",
    targetTable: "payouts",
    targetId: payout._id,
    details: { kind: payout.kind, amount: payout.amount, orderId },
  });
}

async function markPendingReview(
  ctx: MutationCtx,
  payout: Doc<"payouts">,
  orderId: string,
): Promise<void> {
  if (payout.status === "pending_review") return;
  await ctx.db.patch(payout._id, { status: "pending_review", providerOrderId: orderId });
  await logAudit(ctx, {
    action: "payout.pending_review",
    targetTable: "payouts",
    targetId: payout._id,
    details: { orderId },
  });
  await alertModerators(ctx, fr.notifications.payoutInReviewDetail(payout._id), PAYOUTS_PAGE);
}

async function markFailed(
  ctx: MutationCtx,
  payout: Doc<"payouts">,
  error: string,
  orderId?: string,
): Promise<void> {
  await ctx.db.patch(payout._id, {
    status: "failed",
    error,
    ...(orderId ? { providerOrderId: orderId } : {}),
  });
  await logAudit(ctx, {
    action: "payout.failed",
    targetTable: "payouts",
    targetId: payout._id,
    details: { error, orderId: orderId ?? null },
  });
  await alertModerators(ctx, fr.notifications.payoutFailedDetail(payout._id, error), PAYOUTS_PAGE);
}

export const payoutCompleted = internalMutation({
  args: {
    payoutId: v.id("payouts"),
    providerOrderId: v.string(),
    reviewPending: v.boolean(),
  },
  handler: async (ctx, { payoutId, providerOrderId, reviewPending }) => {
    const payout = await ctx.db.get(payoutId);
    if (!payout) return;
    await closeAttempt(ctx, payoutId, {
      outcome: reviewPending ? "pending" : "completed",
      orderId: providerOrderId,
    });
    if (!reviewPending) await settleCompleted(ctx, payout, providerOrderId);
    else if (payout.status !== "completed") await markPendingReview(ctx, payout, providerOrderId);
  },
});

/** `409`: another payout is running. Requeue to retry, counting the attempt; give up after the cap. */
export const payoutConflict = internalMutation({
  args: { payoutId: v.id("payouts") },
  handler: async (ctx, { payoutId }) => {
    const payout = await ctx.db.get(payoutId);
    if (!payout || payout.status !== "sending") return;
    await closeAttempt(ctx, payoutId, { outcome: "conflict" });
    const attempts = payout.attempts + 1;
    if (attempts > MAX_PAYOUT_ATTEMPTS) {
      await ctx.db.patch(payoutId, { status: "failed", attempts, error: "too many 409 retries" });
      await logAudit(ctx, {
        action: "payout.failed",
        targetTable: "payouts",
        targetId: payoutId,
        details: { reason: "max_attempts" },
      });
      await alertModerators(
        ctx,
        fr.notifications.payoutBlockedDetail(payoutId, attempts),
        PAYOUTS_PAGE,
      );
      return;
    }
    await ctx.db.patch(payoutId, { status: "queued", attempts });
  },
});

/**
 * Balance too low for this payout: leave the row `queued` (no attempt counted) and record it. The
 * worker skips it and tries smaller payouts behind it; the moderator alert is raised once per tick
 * by `alertShortBalance`, not here, so a persistently short balance does not spam every moderator.
 */
export const payoutInsufficientBalance = internalMutation({
  args: { payoutId: v.id("payouts"), balance: v.number() },
  handler: async (ctx, { payoutId, balance }) => {
    const payout = await ctx.db.get(payoutId);
    if (!payout || payout.status !== "sending") return;
    await ctx.db.patch(payoutId, { status: "queued" });
    await logAudit(ctx, {
      action: "payout.insufficient_balance",
      targetTable: "payouts",
      targetId: payoutId,
      details: { amount: payout.amount, balance },
    });
  },
});

/** Alert moderators that the balance is short, at most once per `BALANCE_ALERT_THROTTLE_MS`. */
export const alertShortBalance = internalMutation({
  args: { count: v.number(), balance: v.number() },
  handler: async (ctx, { count, balance }) => {
    const last = await ctx.db
      .query("auditLog")
      .withIndex("by_action_created", (q) => q.eq("action", "payout.short_balance_alert"))
      .order("desc")
      .first();
    if (last && Date.now() - last.createdAt < BALANCE_ALERT_THROTTLE_MS) return;
    await logAudit(ctx, {
      action: "payout.short_balance_alert",
      targetTable: "payouts",
      targetId: "worker",
      details: { count, balance },
    });
    await alertModerators(ctx, fr.notifications.payoutBalanceLowDetail(formatFCFA(balance), count));
  },
});

/** A transient read error (e.g. the balance check failed): requeue without counting an attempt. */
export const requeuePayout = internalMutation({
  args: { payoutId: v.id("payouts") },
  handler: async (ctx, { payoutId }) => {
    const payout = await ctx.db.get(payoutId);
    if (payout?.status === "sending") await ctx.db.patch(payoutId, { status: "queued" });
  },
});

/** Timeout, 5xx or unusable answer: the outcome is unknown. NEVER resend — reconcile instead. */
export const payoutUnknown = internalMutation({
  args: { payoutId: v.id("payouts"), error: v.string(), orderId: v.optional(v.string()) },
  handler: async (ctx, { payoutId, error, orderId }) => {
    const payout = await ctx.db.get(payoutId);
    if (!payout || payout.status !== "sending") return;
    await closeAttempt(ctx, payoutId, { outcome: "unknown", orderId, error });
    await ctx.db.patch(payoutId, {
      status: "unknown",
      error,
      unresolvedAlertAt: undefined,
      providerOrderId: orderId,
    });
    await logAudit(ctx, {
      action: "payout.unknown",
      targetTable: "payouts",
      targetId: payoutId,
      details: { error, orderId: orderId ?? null },
    });
  },
});

/** A refused request (documented 4xx) or an order NabooPay reports failed: alert for handling. */
export const payoutFailed = internalMutation({
  args: { payoutId: v.id("payouts"), error: v.string(), orderId: v.optional(v.string()) },
  handler: async (ctx, { payoutId, error, orderId }) => {
    const payout = await ctx.db.get(payoutId);
    if (!payout || payout.status !== "sending") return;
    await closeAttempt(ctx, payoutId, { outcome: orderId ? "failed" : "refused", orderId, error });
    await markFailed(ctx, payout, error, orderId);
  },
});

// ---------------------------------------------------------------------------
// Checking a payout with NabooPay. Reads only: nothing here ever sends money.
// ---------------------------------------------------------------------------

const attemptUpdateV = v.object({
  number: v.number(),
  outcome: v.union(v.literal("completed"), v.literal("pending"), v.literal("failed")),
  orderId: v.string(),
});

interface CheckResult {
  verdict: PayoutVerdict;
  /** The order that paid, or that is still pending. */
  orderId?: string;
  updates: Infer<typeof attemptUpdateV>[];
}

/** The payout, its attempts, and whether another unresolved payout could be mistaken for each. */
export const checkSnapshot = internalQuery({
  args: { payoutId: v.id("payouts") },
  handler: async (
    ctx,
    { payoutId },
  ): Promise<{ status: PayoutStatus; attempts: AttemptFacts[] } | null> => {
    const payout = await ctx.db.get(payoutId);
    if (!payout) return null;
    const stored = await attemptsOf(ctx, payoutId);
    const legacy = stored.length === 0 ? legacyAttempt(payout) : null;
    const own = legacy ? [legacy] : stored;

    const attempts: AttemptFacts[] = [];
    for (const a of own) {
      const samePhone = await ctx.db
        .query("payoutAttempts")
        .withIndex("by_phone", (q) => q.eq("phone", a.phone))
        .collect();
      const unresolved = samePhone.filter(
        (o) =>
          !(o.payoutId === payoutId && o.number === a.number) &&
          o.amount === a.amount &&
          o.orderId === undefined &&
          (o.outcome === "unknown" || o.outcome === "sending") &&
          (a.legacy ||
            o.legacy ||
            Math.abs(o.startedAt - a.startedAt) <= ATTEMPT_WINDOW_MS + CLOCK_SKEW_MS),
      );
      let rival = unresolved.length > 0;
      if (!rival) {
        // Payouts left `unknown` before the attempt history existed.
        const unknown = await ctx.db
          .query("payouts")
          .withIndex("by_status_created", (q) => q.eq("status", "unknown"))
          .collect();
        for (const p of unknown) {
          if (p._id === payoutId || p.providerOrderId) continue;
          if (p.phone !== a.phone || p.amount !== a.amount) continue;
          if ((await attemptsOf(ctx, p._id)).length === 0) rival = true;
        }
      }
      attempts.push({
        number: a.number,
        outcome: a.outcome,
        orderId: a.orderId,
        amount: a.amount,
        method: a.method,
        phone: a.phone,
        startedAt: a.startedAt,
        legacy: a.legacy,
        rival,
      });
    }
    return { status: payout.status, attempts };
  },
});

/** Among `orderIds`, those already recorded on a payout or an attempt (so accounted for). */
export const claimedOrders = internalQuery({
  args: { orderIds: v.array(v.string()) },
  handler: async (ctx, { orderIds }): Promise<string[]> => {
    const claimed: string[] = [];
    for (const orderId of orderIds) {
      const payout = await ctx.db
        .query("payouts")
        .withIndex("by_order", (q) => q.eq("providerOrderId", orderId))
        .first();
      const attempt = await ctx.db
        .query("payoutAttempts")
        .withIndex("by_order", (q) => q.eq("orderId", orderId))
        .first();
      if (payout || attempt) claimed.push(orderId);
    }
    return claimed;
  },
});

/**
 * Asks NabooPay what became of every earlier request of a payout. `not_paid` needs each of them to
 * be proven unpaid (lib/payoutEvidence.ts) and no unexplained payout of the same amount to the same
 * number. Whatever cannot be read or attributed ends as `unreadable` or `unproven`, never as a yes.
 */
async function checkWithProvider(
  ctx: ActionCtx,
  payoutId: Id<"payouts">,
  attempts: AttemptFacts[],
): Promise<CheckResult> {
  const provider = getPaymentProvider();
  const updates: CheckResult["updates"] = [];
  const lists = new Map<string, { items: PayoutListItem[]; complete: boolean }>();
  const claimed = new Set<string>();

  const listFor = async (phone: string) => {
    const known = lists.get(phone);
    if (known) return known;
    const starts = attempts.filter((a) => a.phone === phone).map((a) => a.startedAt);
    const list = await provider.listPayouts({
      recipientPhone: phone,
      since: Math.min(...starts) - CLOCK_SKEW_MS,
    });
    const orders = await ctx.runQuery(internal.payouts.claimedOrders, {
      orderIds: list.items.map((item) => item.orderId),
    });
    for (const order of orders) claimed.add(order);
    lists.set(phone, list);
    return list;
  };

  let pending: string | undefined;
  let unproven = false;
  try {
    for (const attempt of attempts) {
      let orderId = attempt.orderId;
      let status: string | undefined;
      if (orderId) {
        status = (await provider.getPayout(orderId)).status;
      } else if (isProvenUnpaid(attempt)) {
        continue;
      } else {
        const match = matchAttempt(attempt, await listFor(attempt.phone), claimed);
        orderId = match?.orderId;
        status = match?.status;
        if (orderId) claimed.add(orderId);
      }
      if (orderId && status === "completed") {
        updates.push({ number: attempt.number, outcome: "completed", orderId });
        return { verdict: "paid", orderId, updates };
      }
      if (orderId && status === "pending") {
        updates.push({ number: attempt.number, outcome: "pending", orderId });
        pending = orderId;
      } else if (orderId && status !== undefined && isDeadStatus(status)) {
        updates.push({ number: attempt.number, outcome: "failed", orderId });
      } else {
        unproven = true;
      }
    }
    if (pending) return { verdict: "pending", orderId: pending, updates };
    if (unproven || attempts.length === 0) return { verdict: "unproven", updates };
    // Everything looks unpaid. Last safeguard: no payout of ours may have slipped our records.
    for (const { phone, amount } of attempts) {
      const list = await listFor(phone);
      if (!list.complete || hasUnexplainedPayout(list.items, amount, claimed)) {
        return { verdict: "unproven", updates };
      }
    }
    return { verdict: "not_paid", updates };
  } catch (error) {
    // The message can hold the recipient's number (it is in the list URL): log the status only.
    const status = error instanceof PaymentProviderError ? error.status : undefined;
    console.error(`payout check ${payoutId} could not read NabooPay (${status ?? "no answer"})`);
    return { verdict: "unreadable", updates };
  }
}

const checkSourceV = v.union(v.literal("cron"), v.literal("moderator"), v.literal("worker"));

/** Applies what a check established. Only `paid` touches the ledger, and only once. */
export const applyCheck = internalMutation({
  args: {
    payoutId: v.id("payouts"),
    verdict: payoutVerdictV,
    orderId: v.optional(v.string()),
    updates: v.array(attemptUpdateV),
    source: checkSourceV,
    actorId: v.optional(v.id("users")),
  },
  handler: async (
    ctx,
    { payoutId, verdict, orderId, updates, source, actorId },
  ): Promise<{ status: PayoutStatus }> => {
    const payout = await ctx.db.get(payoutId);
    if (!payout) throw new Error(`payout ${payoutId} not found`);
    const attempts = updates.length > 0 ? await ensureAttempts(ctx, payout) : [];
    for (const update of updates) {
      const attempt = attempts.find((a) => a.number === update.number);
      if (!attempt || (attempt.outcome === update.outcome && attempt.orderId === update.orderId)) {
        continue;
      }
      await ctx.db.patch(attempt._id, {
        outcome: update.outcome,
        orderId: update.orderId,
        endedAt: Date.now(),
      });
    }
    await ctx.db.patch(payoutId, { lastCheckAt: Date.now(), lastCheckVerdict: verdict });
    if (source === "moderator") {
      await logAudit(ctx, {
        actorId,
        action: "payout.recheck",
        targetTable: "payouts",
        targetId: payoutId,
        details: { verdict, statusBefore: payout.status, orderId: orderId ?? null },
      });
    }

    // The row may have moved while NabooPay was being asked. A request in flight belongs to the
    // worker: only its own check may touch it.
    const inFlight = payout.status === "sending" && source !== "worker";
    if (verdict === "paid" && orderId) {
      if (inFlight) {
        await logAudit(ctx, {
          action: "payout.late_success",
          targetTable: "payouts",
          targetId: payoutId,
          details: { orderId },
        });
        await alertModerators(
          ctx,
          fr.notifications.payoutDuplicateDetail(payoutId, orderId),
          PAYOUTS_PAGE,
        );
      } else {
        await settleCompleted(ctx, payout, orderId);
      }
    } else if (verdict === "pending" && orderId) {
      if (!inFlight && payout.status !== "completed") {
        await markPendingReview(ctx, payout, orderId);
      }
    } else if (verdict === "not_paid") {
      if (payout.status === "unknown" || payout.status === "pending_review") {
        await markFailed(
          ctx,
          payout,
          "NabooPay reports the payout as failed",
          updates.at(-1)?.orderId,
        );
      }
    } else if (source === "worker" && payout.status === "sending") {
      // Before a retry. Unreadable: try again at the next tick. Unproven: stop and tell a person.
      if (verdict === "unreadable") await ctx.db.patch(payoutId, { status: "queued" });
      else await markFailed(ctx, payout, "an earlier attempt could not be proven unpaid");
    } else if (verdict === "unproven" && payout.status === "unknown") {
      const last = (await attemptsOf(ctx, payoutId)).at(-1);
      const settled = !last || Date.now() - last.startedAt >= UNRESOLVED_ALERT_AFTER_MS;
      if (settled && payout.unresolvedAlertAt === undefined) {
        await ctx.db.patch(payoutId, { unresolvedAlertAt: Date.now() });
        await alertModerators(ctx, fr.notifications.payoutUnresolvedDetail(payoutId), PAYOUTS_PAGE);
      }
    }
    const after = await ctx.db.get(payoutId);
    return { status: after?.status ?? payout.status };
  },
});

/** Asks NabooPay about a payout and records the answer. */
export async function checkPayout(
  ctx: ActionCtx,
  payoutId: Id<"payouts">,
  source: Infer<typeof checkSourceV>,
  actorId?: Id<"users">,
): Promise<{ verdict: PayoutVerdict; status: PayoutStatus }> {
  const snapshot = await ctx.runQuery(internal.payouts.checkSnapshot, { payoutId });
  if (!snapshot) throw new Error(`payout ${payoutId} not found`);
  const result = await checkWithProvider(ctx, payoutId, snapshot.attempts);
  const { status } = await ctx.runMutation(internal.payouts.applyCheck, {
    payoutId,
    ...result,
    source,
    actorId,
  });
  return { verdict: result.verdict, status };
}

export const payoutById = internalQuery({
  args: { payoutId: v.id("payouts") },
  handler: async (ctx, { payoutId }) => ctx.db.get(payoutId),
});

/** Settles an `unknown` or `pending_review` payout from NabooPay's records. Never sends money. */
export const reconcile = internalAction({
  args: { payoutId: v.id("payouts") },
  handler: async (ctx, { payoutId }): Promise<{ status: string }> => {
    const payout = await ctx.runQuery(internal.payouts.payoutById, { payoutId });
    if (payout?.status !== "unknown" && payout?.status !== "pending_review") {
      return { status: payout?.status ?? "missing" };
    }
    return { status: (await checkPayout(ctx, payoutId, "cron")).status };
  },
});

// ---------------------------------------------------------------------------
// The worker (cron) — drains `queued` payouts one at a time
// ---------------------------------------------------------------------------

function payoutReason(kind: Doc<"payouts">["kind"]): string {
  return kind === "release" ? "SUNUSOCIAL versement cause" : "SUNUSOCIAL remboursement";
}

export const drainNext = internalAction({
  args: {},
  handler: async (ctx): Promise<{ processed: number }> => {
    const provider = getPaymentProvider();
    let processed = 0;
    // Payouts skipped this tick (short balance, account being changed, NabooPay unreadable);
    // excluded from the next claim so the worker reaches the payouts behind them.
    const skipped: Id<"payouts">[] = [];
    let shortCount = 0;
    let lastShortBalance = 0;
    for (let i = 0; i < DRAIN_BATCH; i++) {
      const claimed = await ctx.runMutation(internal.payouts.claimNext, { exclude: skipped });
      if (!claimed) break; // nothing claimable (queue empty, all skipped, or one already sending)
      const { payoutId } = claimed;

      let balance: number;
      try {
        balance = await provider.getBalance();
      } catch (error) {
        await ctx.runMutation(internal.payouts.requeuePayout, { payoutId });
        console.error(`payout balance check failed: ${String(error)}`);
        break;
      }
      if (balance < claimed.amount) {
        await ctx.runMutation(internal.payouts.payoutInsufficientBalance, { payoutId, balance });
        skipped.push(payoutId);
        shortCount += 1;
        lastShortBalance = balance;
        continue; // try a smaller payout behind it rather than blocking the whole queue
      }

      if (claimed.mustVerify) {
        const { verdict } = await checkPayout(ctx, payoutId, "worker");
        if (verdict !== "not_paid") {
          skipped.push(payoutId);
          continue;
        }
      }

      const to = await ctx.runMutation(internal.payouts.startAttempt, { payoutId });
      if (!to) {
        skipped.push(payoutId);
        continue;
      }
      try {
        const res = await provider.payout({
          ...to,
          amount: claimed.amount,
          reason: payoutReason(claimed.kind),
        });
        if (res.status === "failed") {
          await ctx.runMutation(internal.payouts.payoutFailed, {
            payoutId,
            error: "provider reported failed",
            orderId: res.orderId,
          });
          continue;
        }
        await ctx.runMutation(internal.payouts.payoutCompleted, {
          payoutId,
          providerOrderId: res.orderId,
          reviewPending: res.status === "pending",
        });
        processed += 1;
      } catch (error) {
        const known = error instanceof PaymentProviderError ? error : undefined;
        if (known?.status === 409) {
          await ctx.runMutation(internal.payouts.payoutConflict, { payoutId });
          break; // respect the per-org lock; resume next tick
        }
        if (isRefusal(known?.status)) {
          await ctx.runMutation(internal.payouts.payoutFailed, { payoutId, error: String(error) });
          continue;
        }
        await ctx.runMutation(internal.payouts.payoutUnknown, {
          payoutId,
          error: String(error),
          orderId: known?.orderId,
        });
        await ctx.scheduler.runAfter(0, internal.payouts.reconcile, { payoutId });
        break; // leave NabooPay alone until the next tick
      }
    }
    if (shortCount > 0) {
      await ctx.runMutation(internal.payouts.alertShortBalance, {
        count: shortCount,
        balance: lastShortBalance,
      });
    }
    return { processed };
  },
});

// ---------------------------------------------------------------------------
// Pending-review polling + unknown reconciliation (crons)
// ---------------------------------------------------------------------------

export const payoutsByStatus = internalQuery({
  args: { status: payoutStatusV },
  handler: async (ctx, { status }) => {
    return await ctx.db
      .query("payouts")
      .withIndex("by_status_created", (q) => q.eq("status", status))
      .take(CHECK_BATCH);
  },
});

/** Poll NabooPay for payouts stuck in manual review (> 2,000,000 XOF). */
export const pollPendingReview = internalAction({
  args: {},
  handler: async (ctx): Promise<{ polled: number }> => {
    const rows = await ctx.runQuery(internal.payouts.payoutsByStatus, { status: "pending_review" });
    for (const row of rows) await checkPayout(ctx, row._id, "cron");
    return { polled: rows.length };
  },
});

/**
 * A row left `sending` by a worker that died (an action lives 10 minutes at most) would block every
 * payout. Its request may have gone out, so it becomes `unknown`; it is requeued only when no
 * attempt was started.
 */
export const releaseStaleClaims = internalMutation({
  args: {},
  handler: async (ctx): Promise<void> => {
    const rows = await ctx.db
      .query("payouts")
      .withIndex("by_status_created", (q) => q.eq("status", "sending"))
      .collect();
    for (const payout of rows) {
      if (Date.now() - (payout.claimedAt ?? payout.createdAt) < STALE_CLAIM_MS) continue;
      const last = (await attemptsOf(ctx, payout._id)).at(-1);
      if (payout.claimedAt !== undefined && last?.outcome !== "sending") {
        await ctx.db.patch(payout._id, { status: "queued" });
        continue;
      }
      const error = "the worker stopped before recording the outcome";
      await closeAttempt(ctx, payout._id, { outcome: "unknown", error });
      await ctx.db.patch(payout._id, { status: "unknown", error, unresolvedAlertAt: undefined });
      await logAudit(ctx, {
        action: "payout.unknown",
        targetTable: "payouts",
        targetId: payout._id,
        details: { error },
      });
    }
  },
});

/** Safety net: reconcile any `unknown` rows whose inline reconciliation did not run or finish. */
export const reconcileUnknown = internalAction({
  args: {},
  handler: async (ctx): Promise<{ scheduled: number }> => {
    await ctx.runMutation(internal.payouts.releaseStaleClaims, {});
    const rows = await ctx.runQuery(internal.payouts.payoutsByStatus, { status: "unknown" });
    for (const [i, row] of rows.entries()) {
      // Spread out to stay under NabooPay's 100 requests per minute and endpoint.
      await ctx.scheduler.runAfter(i * 2_000, internal.payouts.reconcile, { payoutId: row._id });
    }
    return { scheduled: rows.length };
  },
});

// ---------------------------------------------------------------------------
// Retry (convex/payoutReview.ts) and NabooPay support's answer (convex/admin.ts)
// ---------------------------------------------------------------------------

/**
 * Puts a failed payout back in the queue. Atomic: of two moderators, one finds it already queued.
 * The caller has just checked it with NabooPay, and the worker checks again before sending.
 */
export async function requeueForRetry(
  ctx: MutationCtx,
  payout: Doc<"payouts">,
  { actorId, reason }: { actorId: Id<"users">; reason: string },
): Promise<void> {
  const attempts = await ensureAttempts(ctx, payout);
  await ctx.db.patch(payout._id, { status: "queued", attempts: 0, error: undefined });
  await logAudit(ctx, {
    actorId,
    action: "payout.retry",
    targetTable: "payouts",
    targetId: payout._id,
    details: {
      reason,
      amount: payout.amount,
      earlierAttempts: attempts.map((a) => ({
        number: a.number,
        outcome: a.outcome,
        orderId: a.orderId ?? null,
      })),
    },
  });
}

/**
 * Records what NabooPay support answered about a payout the API cannot settle. `paid` settles the
 * ledger with their order id; `not_paid` closes the unproven attempts, after which a moderator can
 * retry (every check still applies). Sends nothing.
 */
export const settleFromSupport = internalMutation({
  args: {
    payoutId: v.id("payouts"),
    outcome: v.union(v.literal("paid"), v.literal("not_paid")),
    reference: v.string(),
    orderId: v.optional(v.string()),
  },
  handler: async (ctx, { payoutId, outcome, reference, orderId }): Promise<{ status: string }> => {
    const payout = await ctx.db.get(payoutId);
    if (!payout) throw new Error("payout not found");
    if (payout.status !== "unknown" && payout.status !== "failed") {
      throw new Error(`payout is ${payout.status}: only unknown or failed ones can be settled`);
    }
    const supportReference = reference.trim();
    if (!supportReference) throw new Error("reference is required");
    if (outcome === "paid" && !orderId?.trim()) throw new Error("orderId is required when paid");

    const attempts = await ensureAttempts(ctx, payout);
    await logAudit(ctx, {
      action: "payout.support_answer",
      targetTable: "payouts",
      targetId: payoutId,
      details: { outcome, reference: supportReference, orderId: orderId ?? null },
    });
    if (outcome === "paid") {
      const last = attempts.at(-1);
      if (last) {
        await ctx.db.patch(last._id, {
          outcome: "completed",
          orderId: orderId!.trim(),
          supportReference,
        });
      }
      await settleCompleted(ctx, payout, orderId!.trim());
      return { status: "completed" };
    }
    for (const attempt of attempts) {
      if (isProvenUnpaid(attempt)) continue;
      await ctx.db.patch(attempt._id, { outcome: "not_paid", supportReference });
    }
    await ctx.db.patch(payoutId, { status: "failed", error: "NabooPay support: not paid" });
    return { status: "failed" };
  },
});

// ---------------------------------------------------------------------------
// Daily ledger check (monitoring, DT-4 "every outcome audited")
// ---------------------------------------------------------------------------

export const heldNetTotal = internalQuery({
  args: {},
  handler: async (ctx): Promise<number> => {
    // Scan is bounded in practice by the held-donations volume; a dedicated aggregate can replace it.
    const held = await ctx.db
      .query("donations")
      .withIndex("by_status_created", (q) => q.eq("status", "held"))
      .collect();
    return held.reduce((sum, d) => sum + d.net, 0);
  },
});

export const dailyLedgerCheck = internalAction({
  args: {},
  handler: async (ctx): Promise<{ drift: number }> => {
    const provider = getPaymentProvider();
    const owed = await ctx.runQuery(internal.payouts.heldNetTotal, {});
    let balance: number;
    try {
      balance = await provider.getBalance();
    } catch (error) {
      console.error(`ledger check could not read balance: ${String(error)}`);
      return { drift: 0 };
    }
    // The main balance should cover at least what we still owe as net to structures/donors.
    const drift = balance - owed;
    await ctx.runMutation(internal.payouts.recordLedgerCheck, { owed, balance, drift });
    return { drift };
  },
});

export const recordLedgerCheck = internalMutation({
  args: { owed: v.number(), balance: v.number(), drift: v.number() },
  handler: async (ctx, details) => {
    await logAudit(ctx, {
      action: "ledger.check",
      targetTable: "payouts",
      targetId: "ledger",
      details,
    });
    if (details.drift < 0) {
      await alertModerators(
        ctx,
        fr.notifications.payoutBalanceDriftDetail(formatFCFA(details.balance)),
      );
    }
  },
});
