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
// one is proven unpaid.
//
// How decisions are made: whatever is learnt (the worker's answers, checks, support) is first written
// on the attempts; `syncPayout` then derives the row's status from all of them together
// (`assessAttempts`), and `startAttempt` decides to send from that same stored state.

import { type Infer, v } from "convex/values";

import { DAY_MS, loadConfig } from "../lib/config";
import { formatFCFA } from "../lib/money";
import {
  assessAttempts,
  type AttemptFacts,
  ATTEMPT_WINDOW_MS,
  CLOCK_SKEW_MS,
  hasUnexplainedPayout,
  isDeadStatus,
  isProvenUnpaid,
  isRefusal,
  matchAttempt,
  type PayoutAssessment,
  RETRY_DELAY_MS,
} from "../lib/payoutEvidence";
import { getPaymentProvider } from "../lib/providers";
import {
  PaymentProviderError,
  type PayoutInfo,
  type PayoutList,
  type PayoutResult,
} from "../lib/providers/types";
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
import { methodV, payoutKindV, payoutVerdictV } from "./validators";

/** Most payouts to drain in a single cron tick, to stay well under NabooPay's rate limit. */
const DRAIN_BATCH = 10;
/** 409 answers in a row before a payout is failed for manual handling. */
const MAX_PAYOUT_ATTEMPTS = 5;
/**
 * Payouts checked per cron run: this many `unknown`, `pending_review` and settled-but-followed rows,
 * the ones checked longest ago first, one every CHECK_SPACING_MS. That is 15 a minute, so with the
 * moderators' 20 a minute NabooPay's 100 requests per minute and endpoint are never reached.
 */
const CHECK_BATCH = 35;
const CHECK_SPACING_MS = 4_000;
/** After a settlement, how long the payout's other attempts are still checked, and how often. */
const FOLLOW_MS = 30 * DAY_MS;
const FOLLOW_EVERY_MS = 60 * 60 * 1000;
/** A retry that cannot be verified or funded now is not tried again before this delay. */
const RETRY_BACKOFF_MS = 5 * 60 * 1000;
/** A payout nobody can conclude about after this long is reported to the moderators, once. */
const UNRESOLVED_ALERT_AFTER_MS = 10 * 60 * 1000;
/** The moderators are told, once, when the balance has been unreadable for this long: nothing is sent. */
const BALANCE_UNREADABLE_ALERT_MS = 10 * 60 * 1000;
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

/**
 * Records the outcome of the request in flight. An answer that arrives after the row was declared
 * `unknown` is still kept. Returns false when no attempt was waiting for it.
 */
async function recordOutcome(
  ctx: MutationCtx,
  payoutId: Id<"payouts">,
  result: { outcome: PayoutAttemptOutcome; orderId?: string; error?: string },
): Promise<boolean> {
  const last = (await attemptsOf(ctx, payoutId)).at(-1);
  const late = last?.outcome === "unknown" && !last.orderId && result.outcome !== "unknown";
  if (!last || (last.outcome !== "sending" && !late)) return false;
  await ctx.db.patch(last._id, { ...result, endedAt: Date.now(), checkedAt: Date.now() });
  return true;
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
  /** Changes whenever the target does. Shown to nobody: it only travels with the retry. */
  version: string;
}> {
  const kept = {
    method: payout.method,
    phone: payout.phone,
    name: payout.name,
    version: `${payout.method}:${maskPhone(payout.phone)}`,
  };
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
    version: `${structure.payout.method}:${maskPhone(structure.payout.accountNumber)}:${structure.payout.verifiedAt ?? 0}`,
  };
}

/** The history of a payout, including the attempt implied by a row older than the table. */
export async function attemptHistory(
  ctx: QueryCtx,
  payout: Doc<"payouts">,
): Promise<Omit<Attempt, "_id" | "_creationTime">[]> {
  const stored = await attemptsOf(ctx, payout._id);
  const legacy = stored.length === 0 ? legacyAttempt(payout) : null;
  return legacy ? [legacy] : stored;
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
  const attempts = await attemptHistory(ctx, payout);
  if (assessAttempts(attempts).state !== "unpaid") return "not_proven";
  // Our records are fine, but NabooPay lists something we cannot explain, or not everything.
  if (payout.lastCheckVerdict === "unproven") return "not_confirmed";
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
    const queued = ctx.db
      .query("payouts")
      .withIndex("by_status_created", (q) => q.eq("status", "queued"));
    for await (const next of queued) {
      if (skip.has(next._id) || (next.notBefore ?? 0) > Date.now()) continue;
      if ((await currentRecipient(ctx, next)).changePending) continue; // waits in the queue (DT-5)
      const attempts = await ensureAttempts(ctx, next);
      await ctx.db.patch(next._id, { status: "sending", claimedAt: Date.now() });
      return {
        payoutId: next._id,
        kind: next.kind,
        amount: next.amount,
        mustVerify: attempts.some((a) => a.outcome !== "conflict"),
      };
    }
    return null;
  },
});

/** Returns a claimed row to the queue; a retry waits a little, as each try asks NabooPay again. */
async function backToQueue(ctx: MutationCtx, payout: Doc<"payouts">): Promise<void> {
  const isRetry = (await attemptsOf(ctx, payout._id)).some((a) => a.outcome !== "conflict");
  await ctx.db.patch(payout._id, {
    status: "queued",
    ...(isRetry ? { notBefore: Date.now() + RETRY_BACKOFF_MS } : {}),
  });
}

/**
 * The decision to send, and the last step before the money leaves. It is taken here, in the
 * transaction that records the attempt, from what is stored at this very moment: whatever another
 * check learnt since the worker's own check counts. Returns the recipient, or null when nothing may
 * be sent (the row is then settled, stopped or back in the queue).
 */
export const startAttempt = internalMutation({
  args: { payoutId: v.id("payouts") },
  handler: async (
    ctx,
    { payoutId },
  ): Promise<{ method: Method; phone: string; name: string } | null> => {
    const payout = await ctx.db.get(payoutId);
    if (!payout || payout.status !== "sending") return null;
    const attempts = await ensureAttempts(ctx, payout);
    const { state } = assessAttempts(attempts);
    if (state !== "unpaid" && state !== "never_sent") {
      await syncPayout(ctx, payoutId);
      return null;
    }
    if (attempts.some((a) => a.outcome !== "conflict")) {
      const verified =
        payout.lastCheckVerdict === "not_paid" &&
        (payout.lastCheckAt ?? 0) >= (payout.claimedAt ?? Infinity);
      if (!verified) {
        await backToQueue(ctx, payout);
        return null;
      }
      if (!(await isStillOwed(ctx, payout))) {
        await markFailed(ctx, payout, "not_owed", "the ledger no longer owes this amount");
        return null;
      }
    }
    const { changePending, method, phone, name } = await currentRecipient(ctx, payout);
    if (changePending) {
      await backToQueue(ctx, payout);
      return null;
    }
    const to = { method, phone, name };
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
      number: (attempts.at(-1)?.number ?? 0) + 1,
      amount: payout.amount,
      method: to.method,
      phone: to.phone,
      startedAt: Date.now(),
      outcome: "sending",
    });
    return to;
  },
});

// ---------------------------------------------------------------------------
// From the attempts to the row: the only place that settles, stops or parks a payout
// ---------------------------------------------------------------------------

/** Two NabooPay orders may have paid the same payout: a person must act. */
async function reportDuplicate(
  ctx: MutationCtx,
  payoutId: Id<"payouts">,
  orderId: string,
  settledOrderId: string | undefined,
): Promise<void> {
  await ctx.db.patch(payoutId, { duplicateAt: Date.now() });
  await logAudit(ctx, {
    action: "payout.duplicate",
    targetTable: "payouts",
    targetId: payoutId,
    details: { orderId, settledOrderId: settledOrderId ?? null },
  });
  await alertModerators(
    ctx,
    fr.notifications.payoutDuplicateDetail(payoutId, orderId),
    PAYOUTS_PAGE,
  );
}

/** One order paid while another attempt is still open: it could pay a second time. */
async function reportSecondOpen(
  ctx: MutationCtx,
  payoutId: Id<"payouts">,
  openOrderId: string | undefined,
): Promise<void> {
  await ctx.db.patch(payoutId, { duplicateAt: Date.now() });
  await logAudit(ctx, {
    action: "payout.second_attempt_open",
    targetTable: "payouts",
    targetId: payoutId,
    details: { orderId: openOrderId ?? null },
  });
  await alertModerators(
    ctx,
    fr.notifications.payoutSecondOpenDetail(payoutId, openOrderId),
    PAYOUTS_PAGE,
  );
}

/**
 * Takes a settled payout off the possible double payments once nothing else can have paid it. Its other
 * attempts are still followed, so it is reported again if one of them comes back to life.
 */
async function clearDuplicateIfPaidOnce(ctx: MutationCtx, payoutId: Id<"payouts">): Promise<void> {
  const payout = await ctx.db.get(payoutId);
  if (payout?.duplicateAt === undefined || payout.status !== "completed") return;
  if (payout.strayOrderId !== undefined) return;
  const doubtful = (await attemptsOf(ctx, payoutId)).some((a) =>
    a.outcome === "completed" ? a.orderId !== payout.providerOrderId : !isProvenUnpaid(a),
  );
  if (doubtful) return;
  await ctx.db.patch(payoutId, { duplicateAt: undefined });
  await logAudit(ctx, {
    action: "payout.duplicate_cleared",
    targetTable: "payouts",
    targetId: payoutId,
    details: { orderId: payout.providerOrderId ?? null },
  });
}

/** Marks a payout completed and settles the ledger. Called once per payout. */
async function settleCompleted(
  ctx: MutationCtx,
  payout: Doc<"payouts">,
  orderId: string,
): Promise<void> {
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

async function markUnknown(
  ctx: MutationCtx,
  payout: Doc<"payouts">,
  error: string,
  orderId: string | undefined,
): Promise<void> {
  await ctx.db.patch(payout._id, {
    status: "unknown",
    error,
    unresolvedAlertAt: undefined,
    unreadableSince: undefined,
    providerOrderId: orderId,
  });
  await logAudit(ctx, {
    action: "payout.unknown",
    targetTable: "payouts",
    targetId: payout._id,
    details: { error, orderId: orderId ?? null },
  });
}

/**
 * Brings the row in line with everything its attempts say (DT-4, state table), whoever learnt it.
 * `newlyPaid`: orders just found paid, so that a second one is reported exactly once. `failure`: why
 * the worker's request failed. Only the `paid` state touches the ledger, and only once.
 */
async function syncPayout(
  ctx: MutationCtx,
  payoutId: Id<"payouts">,
  {
    newlyPaid = [],
    failure,
  }: { newlyPaid?: string[]; failure?: { reason: FailureReason; error: string } } = {},
): Promise<PayoutAssessment> {
  const payout = await ctx.db.get(payoutId);
  if (!payout) throw new Error(`payout ${payoutId} not found`);
  const attempts = await attemptsOf(ctx, payoutId);
  const assessment = assessAttempts(attempts);
  const last = attempts.at(-1);
  switch (assessment.state) {
    case "paid": {
      const { orderId, open } = assessment;
      if (attempts.some((a) => a.outcome === "sending")) {
        // Another request is on its way. The row stays `sending`, so that no other payout starts;
        // it is settled when the worker records its answer.
        if (newlyPaid.length > 0) await reportSecondOpen(ctx, payoutId, undefined);
        break;
      }
      if (payout.status !== "completed") {
        await settleCompleted(ctx, payout, orderId);
        // `refused` and `conflict` created nothing: every other attempt could still pay one day.
        const others = attempts.filter(
          (a) => a.orderId !== orderId && a.outcome !== "refused" && a.outcome !== "conflict",
        );
        if (others.length > 0) {
          await ctx.db.patch(payoutId, { following: true, followUntil: Date.now() + FOLLOW_MS });
        }
        if (open) await reportSecondOpen(ctx, payoutId, open.orderId);
      }
      const settled = payout.status === "completed" ? payout.providerOrderId : orderId;
      const paidOrders = new Set(newlyPaid);
      if (payout.status !== "completed") {
        // Orders found paid before the settlement (while another request was on its way) count too.
        for (const a of attempts) if (a.outcome === "completed") paidOrders.add(a.orderId!);
      }
      for (const order of paidOrders) {
        if (order !== settled) await reportDuplicate(ctx, payoutId, order, settled);
      }
      await clearDuplicateIfPaidOnce(ctx, payoutId);
      break;
    }
    case "pending":
      if (payout.status !== "completed" && payout.status !== "pending_review") {
        await markPendingReview(ctx, payout, assessment.orderId);
      }
      break;
    case "unresolved":
      // `failed` rows older than the history stay as they are: a moderator already has them.
      if (payout.status === "sending" || payout.status === "queued") {
        await markUnknown(ctx, payout, last?.error ?? "unknown outcome", last?.orderId);
      }
      break;
    case "unpaid":
      if (failure && payout.status === "sending") {
        await markFailed(ctx, payout, failure.reason, failure.error, last?.orderId);
      } else if (payout.status === "unknown" || payout.status === "pending_review") {
        await markFailed(ctx, payout, "provider", "every attempt is dead", last?.orderId);
      }
      break;
    case "in_flight":
    case "never_sent":
      break;
  }
  return assessment;
}

async function markPendingReview(
  ctx: MutationCtx,
  payout: Doc<"payouts">,
  orderId: string,
): Promise<void> {
  await ctx.db.patch(payout._id, {
    status: "pending_review",
    providerOrderId: orderId,
    unresolvedAlertAt: undefined,
    unreadableSince: undefined,
    reviewAlertAt: undefined,
  });
  await logAudit(ctx, {
    action: "payout.pending_review",
    targetTable: "payouts",
    targetId: payout._id,
    details: { orderId },
  });
  await alertModerators(ctx, fr.notifications.payoutInReviewDetail(payout._id), PAYOUTS_PAGE);
}

type FailureReason = keyof typeof fr.notifications.payoutFailedReasons;

/** `reason` is what the moderators read; `error`, the technical detail kept in the records. */
async function markFailed(
  ctx: MutationCtx,
  payout: Doc<"payouts">,
  reason: FailureReason,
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
    details: { reason, error, orderId: orderId ?? null },
  });
  await alertModerators(
    ctx,
    fr.notifications.payoutFailedDetail(payout._id, fr.notifications.payoutFailedReasons[reason]),
    PAYOUTS_PAGE,
  );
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
    const recorded = await recordOutcome(ctx, payoutId, {
      outcome: reviewPending ? "pending" : "completed",
      orderId: providerOrderId,
    });
    if (recorded) {
      await syncPayout(ctx, payoutId, { newlyPaid: reviewPending ? [] : [providerOrderId] });
      return;
    }
    // No attempt was waiting for this answer: never lose an order that exists.
    console.error(`payout ${payoutId}: answer for ${providerOrderId} without an open attempt`);
    if (payout.providerOrderId !== providerOrderId) {
      // On no attempt: kept on the row, or nothing would say that this order exists.
      await ctx.db.patch(payoutId, { strayOrderId: providerOrderId });
      await reportDuplicate(ctx, payoutId, providerOrderId, payout.providerOrderId);
    }
  },
});

/** `409`: another payout is running. Requeue to retry, counting the attempt; give up after the cap. */
export const payoutConflict = internalMutation({
  args: { payoutId: v.id("payouts") },
  handler: async (ctx, { payoutId }) => {
    const payout = await ctx.db.get(payoutId);
    if (!payout || payout.status !== "sending") return;
    await recordOutcome(ctx, payoutId, { outcome: "conflict" });
    if ((await syncPayout(ctx, payoutId)).state !== "unpaid") return; // an earlier attempt paid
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
    await backToQueue(ctx, payout);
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

/**
 * Follows whether the balance can be read, in the audit log. While it cannot (NabooPay down, or a
 * payout key without the `read` scope) no payout leaves, so the moderators are told once per outage.
 */
export const noteBalanceRead = internalMutation({
  args: { readable: v.boolean() },
  handler: async (ctx, { readable }): Promise<void> => {
    const latest = async (action: string) =>
      (
        await ctx.db
          .query("auditLog")
          .withIndex("by_action_created", (q) => q.eq("action", action))
          .order("desc")
          .first()
      )?._creationTime ?? 0;
    const log = (action: string) =>
      logAudit(ctx, { action, targetTable: "payouts", targetId: "worker" });
    const since = await latest("payout.balance_unreadable");
    const ongoing = since > (await latest("payout.balance_readable"));
    if (readable) {
      if (ongoing) await log("payout.balance_readable");
      return;
    }
    if (!ongoing) {
      await log("payout.balance_unreadable");
      return;
    }
    if (Date.now() - since < BALANCE_UNREADABLE_ALERT_MS) return;
    if ((await latest("payout.balance_unreadable_alert")) > since) return;
    await log("payout.balance_unreadable_alert");
    await alertModerators(ctx, fr.notifications.payoutBalanceUnreadableDetail, PAYOUTS_PAGE);
  },
});

/** A transient read error (e.g. the balance check failed): requeue without counting an attempt. */
export const requeuePayout = internalMutation({
  args: { payoutId: v.id("payouts") },
  handler: async (ctx, { payoutId }) => {
    const payout = await ctx.db.get(payoutId);
    if (payout?.status === "sending") await backToQueue(ctx, payout);
  },
});

/** Timeout, 5xx or unusable answer: the outcome is unknown. NEVER resend — reconcile instead. */
export const payoutUnknown = internalMutation({
  args: { payoutId: v.id("payouts"), error: v.string(), orderId: v.optional(v.string()) },
  handler: async (ctx, { payoutId, error, orderId }) => {
    if (!(await recordOutcome(ctx, payoutId, { outcome: "unknown", orderId, error }))) return;
    await syncPayout(ctx, payoutId);
  },
});

/** A refused request (documented 4xx) or an order NabooPay reports failed: alert for handling. */
export const payoutFailed = internalMutation({
  args: { payoutId: v.id("payouts"), error: v.string(), orderId: v.optional(v.string()) },
  handler: async (ctx, { payoutId, error, orderId }) => {
    const outcome = orderId ? "failed" : "refused";
    if (!(await recordOutcome(ctx, payoutId, { outcome, orderId, error }))) return;
    await syncPayout(ctx, payoutId, {
      failure: { reason: orderId ? "provider" : "refused", error },
    });
  },
});

// ---------------------------------------------------------------------------
// Checking a payout with NabooPay. Reads only: nothing here ever sends money.
// ---------------------------------------------------------------------------

const readingV = v.object({
  number: v.number(),
  outcome: v.union(v.literal("completed"), v.literal("pending"), v.literal("failed")),
  orderId: v.string(),
});

interface CheckResult {
  verdict: PayoutVerdict;
  /** What NabooPay said about each attempt it could answer for. */
  readings: Infer<typeof readingV>[];
  /** When the questions were asked: a slower check never overwrites a more recent one. */
  readAt: number;
  /** Settled payout: a paid order of that amount and number that nothing explains. */
  strayOrderId?: string;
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
    const own = await attemptHistory(ctx, payout);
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
 * Asks NabooPay about every earlier request of a payout, even once one is found paid: a second one
 * must never go unnoticed. `not_paid` needs each of them to be proven unpaid (lib/payoutEvidence.ts)
 * and no unexplained payout of the same amount to the same number. Whatever cannot be read or
 * attributed ends as `unreadable` or `unproven`, never as a yes.
 */
async function checkWithProvider(
  ctx: ActionCtx,
  payoutId: Id<"payouts">,
  { status: payoutStatus, attempts }: { status: PayoutStatus; attempts: AttemptFacts[] },
): Promise<CheckResult> {
  const provider = getPaymentProvider();
  const readAt = Date.now();
  const readings: CheckResult["readings"] = [];
  const lists = new Map<string, PayoutList | null>();
  const claimed = new Set<string>();
  const settled = payoutStatus === "completed";

  // The message of an error can hold the recipient's number (it is in the list URL): log its status.
  const logUnreadable = (error: unknown) => {
    const status = error instanceof PaymentProviderError ? error.status : undefined;
    console.error(`payout check ${payoutId} could not read NabooPay (${status ?? "no answer"})`);
  };
  /** The payouts to a number since our first request to it, or null when they cannot be read. */
  const listFor = async (phone: string): Promise<PayoutList | null> => {
    const known = lists.get(phone);
    if (known !== undefined) return known;
    const starts = attempts.filter((a) => a.phone === phone).map((a) => a.startedAt);
    let list: PayoutList | null = null;
    try {
      list = await provider.listPayouts({
        recipientPhone: phone,
        since: Math.min(...starts) - CLOCK_SKEW_MS,
      });
    } catch (error) {
      logUnreadable(error);
    }
    if (list) {
      const orders = await ctx.runQuery(internal.payouts.claimedOrders, {
        orderIds: list.items.map((item) => item.orderId),
      });
      for (const order of orders) claimed.add(order);
    }
    lists.set(phone, list);
    return list;
  };

  const seen = { paid: false, pending: false, unproven: false, unreadable: false };
  for (const attempt of attempts) {
    if (attempt.outcome === "completed") {
      seen.paid = true;
      continue;
    }
    let orderId = attempt.orderId;
    let status: string | undefined;
    if (orderId) {
      try {
        status = (await provider.getPayout(orderId)).status;
      } catch (error) {
        logUnreadable(error);
        const list = await listFor(attempt.phone);
        status = list?.items.find((item) => item.orderId === orderId)?.status;
        if (status === undefined) {
          // Support's answer stands in for an order that cannot be read, as long as the complete
          // list does not contradict it.
          if (attempt.outcome === "not_paid" && list?.complete) continue;
          if (error instanceof PaymentProviderError && error.status === 404) seen.unproven = true;
          else seen.unreadable = true;
          continue;
        }
      }
    } else if (isProvenUnpaid(attempt)) {
      continue;
    } else {
      const list = await listFor(attempt.phone);
      if (!list) {
        seen.unreadable = true;
        continue;
      }
      const match = matchAttempt(attempt, list, claimed);
      orderId = match?.orderId;
      status = match?.status;
      if (orderId) claimed.add(orderId);
    }
    if (orderId && status === "completed") {
      readings.push({ number: attempt.number, outcome: "completed", orderId });
      seen.paid = true;
    } else if (orderId && status === "pending") {
      readings.push({ number: attempt.number, outcome: "pending", orderId });
      seen.pending = true;
    } else if (orderId && status !== undefined && isDeadStatus(status)) {
      readings.push({ number: attempt.number, outcome: "failed", orderId });
    } else {
      seen.unproven = true;
    }
  }

  let strayOrderId: string | undefined;
  if (settled) {
    // An attempt without order id could own a payout NabooPay recorded late.
    for (const a of attempts) {
      if (a.orderId || a.outcome === "conflict" || a.outcome === "refused") continue;
      const list = await listFor(a.phone);
      strayOrderId ??= list?.items.find(
        (i) => i.amount === a.amount && i.status === "completed" && !claimed.has(i.orderId),
      )?.orderId;
    }
  }
  const result = (verdict: PayoutVerdict): CheckResult => ({
    verdict,
    readings,
    readAt,
    strayOrderId,
  });
  if (seen.paid) return result("paid");
  if (seen.pending) return result("pending");
  if (seen.unreadable) return result("unreadable");
  if (seen.unproven || attempts.length === 0) return result("unproven");
  // Everything looks unpaid. Last safeguard: no payout of ours may have slipped our records.
  for (const { phone, amount } of attempts) {
    const list = await listFor(phone);
    if (!list) return result("unreadable");
    if (!list.complete || hasUnexplainedPayout(list.items, amount, claimed)) {
      return result("unproven");
    }
  }
  return result("not_paid");
}

const checkSourceV = v.union(v.literal("cron"), v.literal("moderator"), v.literal("worker"));

/** Whether an order is recorded on another payout than this one. */
async function belongsElsewhere(
  ctx: QueryCtx,
  orderId: string,
  payoutId: Id<"payouts">,
): Promise<boolean> {
  const payouts = await ctx.db
    .query("payouts")
    .withIndex("by_order", (q) => q.eq("providerOrderId", orderId))
    .collect();
  const attempts = await ctx.db
    .query("payoutAttempts")
    .withIndex("by_order", (q) => q.eq("orderId", orderId))
    .collect();
  return payouts.some((p) => p._id !== payoutId) || attempts.some((a) => a.payoutId !== payoutId);
}

/** Tells the moderators, once, about a payout that nobody can conclude about for 10 minutes. */
async function alertIfStuck(
  ctx: MutationCtx,
  payoutId: Id<"payouts">,
  verdict: PayoutVerdict,
): Promise<void> {
  const payout = await ctx.db.get(payoutId);
  if (!payout) return;
  const now = Date.now();
  if (verdict !== "unreadable") {
    if (payout.unreadableSince) await ctx.db.patch(payoutId, { unreadableSince: undefined });
    if (verdict !== "unproven") return;
  } else if (!payout.unreadableSince) {
    await ctx.db.patch(payoutId, { unreadableSince: now });
  }
  const waiting =
    payout.status === "unknown" || payout.status === "pending_review" || payout.status === "queued";
  if (!waiting || payout.unresolvedAlertAt !== undefined) return;
  const since =
    verdict === "unreadable"
      ? (payout.unreadableSince ?? now)
      : ((await attemptsOf(ctx, payoutId)).at(-1)?.startedAt ?? payout.createdAt);
  if (now - since < UNRESOLVED_ALERT_AFTER_MS) return;
  await ctx.db.patch(payoutId, { unresolvedAlertAt: now });
  await alertModerators(
    ctx,
    verdict === "unreadable"
      ? fr.notifications.payoutUnreadableDetail(payoutId)
      : fr.notifications.payoutUnresolvedDetail(payoutId),
    PAYOUTS_PAGE,
  );
}

/** Reminds the moderators, once, of a payout NabooPay has kept in review for too long. */
async function alertIfReviewDrags(ctx: MutationCtx, payoutId: Id<"payouts">): Promise<void> {
  const payout = await ctx.db.get(payoutId);
  if (payout?.status !== "pending_review" || payout.reviewAlertAt !== undefined) return;
  const pending = (await attemptsOf(ctx, payoutId)).find((a) => a.outcome === "pending");
  const days = loadConfig(process.env).payoutReviewAlertDays;
  if (!pending || Date.now() - pending.startedAt < days * DAY_MS) return;
  await ctx.db.patch(payoutId, { reviewAlertAt: Date.now() });
  await alertModerators(ctx, fr.notifications.payoutReviewLongDetail(payoutId, days), PAYOUTS_PAGE);
}

/** Writes what a check read on the attempts, then lets `syncPayout` conclude from all of them. */
export const applyCheck = internalMutation({
  args: {
    payoutId: v.id("payouts"),
    verdict: payoutVerdictV,
    readings: v.array(readingV),
    readAt: v.number(),
    strayOrderId: v.optional(v.string()),
    source: checkSourceV,
    actorId: v.optional(v.id("users")),
  },
  handler: async (
    ctx,
    { payoutId, verdict, readings, readAt, strayOrderId, source, actorId },
  ): Promise<{ status: PayoutStatus }> => {
    const payout = await ctx.db.get(payoutId);
    if (!payout) throw new Error(`payout ${payoutId} not found`);
    const attempts = await ensureAttempts(ctx, payout);
    const newlyPaid: string[] = [];
    let reopened: string | undefined;
    for (const { number, outcome, orderId } of readings) {
      const attempt = attempts.find((a) => a.number === number);
      // `completed` is final, and a request in flight belongs to the worker that sent it.
      if (!attempt || attempt.outcome === "completed" || attempt.outcome === "sending") continue;
      if (attempt.orderId && attempt.orderId !== orderId) continue;
      if (outcome !== "completed" && (attempt.checkedAt ?? 0) > readAt) continue;
      if (!attempt.orderId && (await belongsElsewhere(ctx, orderId, payoutId))) continue;
      await ctx.db.patch(attempt._id, {
        outcome,
        orderId,
        checkedAt: readAt,
        ...(attempt.outcome === outcome ? {} : { endedAt: Date.now() }),
      });
      if (outcome === "completed") newlyPaid.push(orderId);
      if (outcome === "pending" && attempt.outcome !== "pending") reopened = orderId;
    }
    await ctx.db.patch(payoutId, { lastCheckAt: Date.now(), lastCheckVerdict: verdict });
    if (source === "moderator") {
      await logAudit(ctx, {
        actorId,
        action: "payout.recheck",
        targetTable: "payouts",
        targetId: payoutId,
        details: {
          verdict,
          statusBefore: payout.status,
          orderId: readings.find((r) => r.outcome !== "failed")?.orderId ?? null,
        },
      });
    }

    const assessment = await syncPayout(ctx, payoutId, { newlyPaid });
    let after = (await ctx.db.get(payoutId))!;
    if (source === "worker" && after.status === "sending" && assessment.state !== "in_flight") {
      // Before a retry. `not_paid`: the row stays claimed and `startAttempt` decides. Unproven: stop
      // and tell a person. Anything else: try again later.
      if (verdict === "unproven") {
        await markFailed(ctx, after, "unproven", "an earlier attempt could not be proven unpaid");
      } else if (verdict !== "not_paid") {
        await backToQueue(ctx, after);
      }
    }
    if (after.status === "completed") {
      // Settled before this check, and a dead order came back to life since.
      if (reopened && payout.status === "completed") {
        await reportSecondOpen(ctx, payoutId, reopened);
      }
      if (strayOrderId && strayOrderId !== after.strayOrderId) {
        await ctx.db.patch(payoutId, { strayOrderId });
        await reportDuplicate(ctx, payoutId, strayOrderId, after.providerOrderId);
      }
      if (after.following && Date.now() > (after.followUntil ?? 0)) {
        await ctx.db.patch(payoutId, { following: undefined });
        if (assessment.state === "paid" && assessment.open) {
          await reportSecondOpen(ctx, payoutId, assessment.open.orderId);
        }
      }
    }
    await alertIfStuck(ctx, payoutId, verdict);
    if (verdict === "pending") await alertIfReviewDrags(ctx, payoutId);
    after = (await ctx.db.get(payoutId))!;
    return { status: after.status };
  },
});

/** A check whose result could not be stored: move on to the others, and tell someone if it lasts. */
export const noteCheckError = internalMutation({
  args: { payoutId: v.id("payouts") },
  handler: async (ctx, { payoutId }): Promise<void> => {
    if (!(await ctx.db.get(payoutId))) return;
    await ctx.db.patch(payoutId, { lastCheckAt: Date.now(), lastCheckVerdict: "unreadable" });
    await alertIfStuck(ctx, payoutId, "unreadable");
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
  const result = await checkWithProvider(ctx, payoutId, snapshot);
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

/** Checks one payout with NabooPay (cron). Never sends money. */
export const reconcile = internalAction({
  args: { payoutId: v.id("payouts") },
  handler: async (ctx, { payoutId }): Promise<{ status: string }> => {
    const payout = await ctx.runQuery(internal.payouts.payoutById, { payoutId });
    const open =
      payout?.status === "unknown" || payout?.status === "pending_review" || payout?.following;
    if (!open) return { status: payout?.status ?? "missing" };
    try {
      return { status: (await checkPayout(ctx, payoutId, "cron")).status };
    } catch (error) {
      console.error(`payout check ${payoutId} failed: ${String(error)}`);
      await ctx.runMutation(internal.payouts.noteCheckError, { payoutId });
      return { status: payout.status };
    }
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

      // First: an earlier attempt that finally paid must settle whatever the balance is.
      if (claimed.mustVerify) {
        let verdict: PayoutVerdict | null = null;
        try {
          ({ verdict } = await checkPayout(ctx, payoutId, "worker"));
        } catch (error) {
          console.error(`payout check ${payoutId} failed: ${String(error)}`);
          await ctx.runMutation(internal.payouts.requeuePayout, { payoutId });
          await ctx.runMutation(internal.payouts.noteCheckError, { payoutId });
        }
        if (verdict !== "not_paid") {
          skipped.push(payoutId);
          continue;
        }
      }

      let balance: number;
      try {
        balance = await provider.getBalance();
      } catch (error) {
        await ctx.runMutation(internal.payouts.requeuePayout, { payoutId });
        console.error(`payout balance check failed: ${String(error)}`);
        await ctx.runMutation(internal.payouts.noteBalanceRead, { readable: false });
        break;
      }
      await ctx.runMutation(internal.payouts.noteBalanceRead, { readable: true });
      if (balance < claimed.amount) {
        await ctx.runMutation(internal.payouts.payoutInsufficientBalance, { payoutId, balance });
        skipped.push(payoutId);
        shortCount += 1;
        lastShortBalance = balance;
        continue; // try a smaller payout behind it rather than blocking the whole queue
      }

      const to = await ctx.runMutation(internal.payouts.startAttempt, { payoutId });
      if (!to) {
        skipped.push(payoutId);
        continue;
      }
      let res: PayoutResult | undefined;
      try {
        res = await provider.payout({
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
        // `res` is set when NabooPay answered and storing its answer failed: keep the order id.
        const known = !res && error instanceof PaymentProviderError ? error : undefined;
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
          orderId: res?.orderId ?? known?.orderId,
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
// Checks of every payout still open at NabooPay (cron)
// ---------------------------------------------------------------------------

/** The rows to check now, the ones checked longest ago (or never) first. */
export const openPayouts = internalQuery({
  args: {},
  handler: async (ctx): Promise<Id<"payouts">[]> => {
    const byStatus = (status: PayoutStatus) =>
      ctx.db
        .query("payouts")
        .withIndex("by_status_checked", (q) => q.eq("status", status))
        .take(CHECK_BATCH);
    const followed = await ctx.db
      .query("payouts")
      .withIndex("by_following_checked", (q) =>
        q.eq("following", true).lt("lastCheckAt", Date.now() - FOLLOW_EVERY_MS),
      )
      .take(CHECK_BATCH);
    const rows = [
      ...(await byStatus("unknown")),
      ...(await byStatus("pending_review")),
      ...followed,
    ];
    return rows.sort((a, b) => (a.lastCheckAt ?? 0) - (b.lastCheckAt ?? 0)).map((p) => p._id);
  },
});

function isStaleClaim(payout: Doc<"payouts">): boolean {
  return (
    payout.status === "sending" &&
    Date.now() - (payout.claimedAt ?? payout.createdAt) >= STALE_CLAIM_MS
  );
}

const DEAD_WORKER = "the worker stopped before recording the outcome";

/** Rows left `sending` by a worker that died (an action lives 10 minutes at most). */
export const staleClaims = internalQuery({
  args: {},
  handler: async (ctx): Promise<Id<"payouts">[]> => {
    const rows = await ctx.db
      .query("payouts")
      .withIndex("by_status_created", (q) => q.eq("status", "sending"))
      .collect();
    return rows.filter(isStaleClaim).map((p) => p._id);
  },
});

/**
 * Frees a stale row, which would block every payout. Its request may have gone out, so it becomes
 * `unknown`; it is requeued only when no attempt was started.
 */
export const releaseStaleClaim = internalMutation({
  args: { payoutId: v.id("payouts") },
  handler: async (ctx, { payoutId }): Promise<void> => {
    const payout = await ctx.db.get(payoutId);
    if (!payout || !isStaleClaim(payout)) return;
    const last = (await attemptsOf(ctx, payoutId)).at(-1);
    if (payout.claimedAt !== undefined && last?.outcome !== "sending") {
      await ctx.db.patch(payoutId, { status: "queued" });
      return;
    }
    await ensureAttempts(ctx, payout);
    await recordOutcome(ctx, payoutId, { outcome: "unknown", error: DEAD_WORKER });
    await syncPayout(ctx, payoutId);
  },
});

/**
 * When `releaseStaleClaim` throws: the row leaves `sending` without touching the ledger, so that the
 * other payouts go on. If this claim sent nothing and no attempt ever paid, there is nothing to park:
 * it returns to the queue, where every check applies again. Otherwise (an attempt paid but the ledger
 * cannot be settled, or a request may have gone out) it becomes `unknown`, which is never sent, the
 * moderators are told, and each later check tries to conclude again.
 */
export const parkStaleClaim = internalMutation({
  args: { payoutId: v.id("payouts") },
  handler: async (ctx, { payoutId }): Promise<void> => {
    const payout = await ctx.db.get(payoutId);
    if (!payout || !isStaleClaim(payout)) return;
    const attempts = await ensureAttempts(ctx, payout);
    const paid = attempts.find((a) => a.outcome === "completed");
    if (!paid && payout.claimedAt !== undefined && attempts.at(-1)?.outcome !== "sending") {
      await ctx.db.patch(payoutId, { status: "queued" });
      return;
    }
    await recordOutcome(ctx, payoutId, { outcome: "unknown", error: DEAD_WORKER });
    await markUnknown(
      ctx,
      payout,
      "the outcome could not be recorded",
      paid?.orderId ?? payout.providerOrderId,
    );
    await ctx.db.patch(payoutId, { unresolvedAlertAt: Date.now() }); // this alert is the only one
    await alertModerators(ctx, fr.notifications.payoutNotRecordedDetail(payoutId), PAYOUTS_PAGE);
  },
});

/** One transaction per row, so that a row that cannot be settled never blocks the others. */
async function releaseStaleClaims(ctx: ActionCtx): Promise<void> {
  for (const payoutId of await ctx.runQuery(internal.payouts.staleClaims, {})) {
    try {
      await ctx.runMutation(internal.payouts.releaseStaleClaim, { payoutId });
    } catch (error) {
      console.error(`stale payout ${payoutId} could not be released: ${String(error)}`);
      try {
        await ctx.runMutation(internal.payouts.parkStaleClaim, { payoutId });
      } catch (parkError) {
        console.error(`stale payout ${payoutId} could not be parked: ${String(parkError)}`);
      }
    }
  }
}

/**
 * Every 10 minutes: checks unknown payouts, those under NabooPay review (> 2,000,000 XOF) and settled
 * ones with another attempt to follow. Each is its own job, so one that fails never stops the rest.
 */
export const checkOpenPayouts = internalAction({
  args: {},
  handler: async (ctx): Promise<{ scheduled: number }> => {
    await releaseStaleClaims(ctx);
    const ids = await ctx.runQuery(internal.payouts.openPayouts, {});
    for (const [i, payoutId] of ids.entries()) {
      await ctx.scheduler.runAfter(i * CHECK_SPACING_MS, internal.payouts.reconcile, { payoutId });
    }
    return { scheduled: ids.length };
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
  await ctx.db.patch(payout._id, {
    status: "queued",
    attempts: 0,
    error: undefined,
    notBefore: undefined,
    unresolvedAlertAt: undefined,
    unreadableSince: undefined,
  });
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

const supportAnswerV = {
  payoutId: v.id("payouts"),
  outcome: v.union(v.literal("paid"), v.literal("not_paid")),
  /** Support's ticket or message, kept in the audit log. */
  reference: v.string(),
  /** Typed again by the operator, so that a wrong `payoutId` is refused. */
  amount: v.number(),
  /** The last 4 digits (or more) of the number support answered about. */
  phoneEnding: v.string(),
  /** Required for `paid`. */
  orderId: v.optional(v.string()),
  /** Record the answer although NabooPay cannot show the order it is about. */
  unreadableOrder: v.optional(v.boolean()),
};

const digits = (value: string) => value.replace(/\D/g, "");

/**
 * Records what NabooPay support answered about a payout the API cannot settle (run from the CLI, see
 * convex/admin.ts). `paid` settles the ledger with their order id; `not_paid` closes the unproven
 * attempts to that number, after which a moderator can retry (every check still applies). Sends
 * nothing. NabooPay is asked first: support's answer never overrides an order it reports paid or
 * pending, and a mistyped order, amount or number is refused.
 */
export const settleFromSupport = internalAction({
  args: supportAnswerV,
  handler: async (ctx, args): Promise<{ status: string }> => {
    const orderId = args.orderId?.trim();
    if (args.outcome === "paid" && !orderId) throw new Error("orderId is required when paid");
    await ctx.runQuery(internal.payouts.assertSupportAnswer, args);

    const { verdict, status } = await checkPayout(ctx, args.payoutId, "cron");
    if (status === "completed") return { status }; // NabooPay settled it meanwhile
    if (args.outcome === "not_paid") {
      if (verdict === "pending") {
        throw new Error("NabooPay reports this payout as pending: nothing was recorded");
      }
      if (verdict === "unreadable" && !args.unreadableOrder) {
        throw new Error(
          "NabooPay cannot be read: try later, or confirm with unreadableOrder: true",
        );
      }
      return await ctx.runMutation(internal.payouts.recordSupportAnswer, args);
    }

    let order: PayoutInfo | null = null;
    try {
      order = await getPaymentProvider().getPayout(orderId!);
    } catch (error) {
      const code = error instanceof PaymentProviderError ? error.status : undefined;
      if (!args.unreadableOrder) {
        throw new Error(
          `order ${orderId} cannot be read (${code ?? "no answer"}): check it, or confirm with unreadableOrder: true`,
        );
      }
    }
    if (order) {
      if (order.status !== "completed") {
        throw new Error(`NabooPay reports order ${orderId} as ${order.status}`);
      }
      if (order.amount !== undefined && order.amount !== args.amount) {
        throw new Error(`order ${orderId} paid another amount`);
      }
      if (order.phone !== undefined && !digits(order.phone).endsWith(digits(args.phoneEnding))) {
        throw new Error(`order ${orderId} paid another number`);
      }
    }
    return await ctx.runMutation(internal.payouts.recordSupportAnswer, {
      ...args,
      orderId,
      orderVerified: order?.amount !== undefined && order.phone !== undefined,
    });
  },
});

/** Loads the payout a support answer is about, or throws when the answer does not fit it. */
async function payoutForSupport(
  ctx: QueryCtx,
  args: { payoutId: Id<"payouts">; amount: number; phoneEnding: string; reference: string },
): Promise<{ payout: Doc<"payouts">; ending: string }> {
  const payout = await ctx.db.get(args.payoutId);
  if (!payout) throw new Error("payout not found");
  if (!["unknown", "failed", "pending_review"].includes(payout.status)) {
    throw new Error(
      `payout is ${payout.status}: only unknown, failed or pending_review ones can be settled`,
    );
  }
  if (!args.reference.trim()) throw new Error("reference is required");
  if (args.amount !== payout.amount) throw new Error("amount does not match this payout");
  const ending = digits(args.phoneEnding);
  if (ending.length < 4) throw new Error("phoneEnding needs at least 4 digits");
  const attempts = await attemptHistory(ctx, payout);
  if (!attempts.some((a) => a.phone.endsWith(ending))) {
    throw new Error("no attempt of this payout was sent to a number with this ending");
  }
  return { payout, ending };
}

export const assertSupportAnswer = internalQuery({
  args: supportAnswerV,
  handler: async (ctx, args): Promise<null> => {
    await payoutForSupport(ctx, args);
    return null;
  },
});

export const recordSupportAnswer = internalMutation({
  args: {
    ...supportAnswerV,
    /** NabooPay confirmed the order's status, amount and number. */
    orderVerified: v.optional(v.boolean()),
  },
  handler: async (ctx, args): Promise<{ status: string }> => {
    const { payout, ending } = await payoutForSupport(ctx, args);
    const { payoutId, outcome, orderId } = args;
    const supportReference = args.reference.trim();
    const attempts = await ensureAttempts(ctx, payout);
    const mine = attempts.filter((a) => a.phone.endsWith(ending));
    const concerned: number[] = [];

    if (outcome === "paid") {
      if (!orderId) throw new Error("orderId is required when paid");
      if (await belongsElsewhere(ctx, orderId, payoutId)) {
        throw new Error(`order ${orderId} already belongs to another payout`);
      }
      const answer = { outcome: "completed" as const, orderId, supportReference };
      if (attempts.some((a) => a.orderId === orderId && !mine.includes(a))) {
        throw new Error(`order ${orderId} was sent to another number`);
      }
      const unresolved = mine.filter((a) => !a.orderId && !isProvenUnpaid(a));
      const attempt = mine.find((a) => a.orderId === orderId) ?? unresolved[0];
      if (attempt) {
        // Never replaces the order id an attempt already has.
        await ctx.db.patch(attempt._id, { ...answer, endedAt: Date.now() });
        concerned.push(attempt.number);
      } else if (args.orderVerified) {
        // Paid outside the app (NabooPay dashboard): one more line in the history.
        const number = attempts.at(-1)!.number + 1;
        const now = Date.now();
        await ctx.db.insert("payoutAttempts", {
          payoutId,
          number,
          amount: payout.amount,
          method: mine[0].method,
          phone: mine[0].phone,
          startedAt: now,
          endedAt: now,
          ...answer,
        });
        concerned.push(number);
      } else {
        throw new Error("no attempt can own this order, and NabooPay does not confirm it");
      }
    } else {
      for (const attempt of mine) {
        if (attempt.outcome === "completed" || attempt.outcome === "sending") {
          throw new Error(`attempt ${attempt.number} is ${attempt.outcome}`);
        }
        if (isProvenUnpaid(attempt)) continue;
        await ctx.db.patch(attempt._id, { outcome: "not_paid", supportReference });
        concerned.push(attempt.number);
      }
      if (concerned.length === 0) {
        throw new Error("nothing to record: these attempts are already proven unpaid");
      }
      // The next check decides again whether it can be retried.
      await ctx.db.patch(payoutId, { lastCheckVerdict: undefined });
    }
    await logAudit(ctx, {
      action: "payout.support_answer",
      targetTable: "payouts",
      targetId: payoutId,
      details: {
        outcome,
        reference: supportReference,
        orderId: orderId ?? null,
        orderVerified: args.orderVerified ?? false,
        unreadableOrder: args.unreadableOrder ?? false,
        amount: args.amount,
        phoneEnding: ending,
        attempts: concerned,
        statusBefore: payout.status,
      },
    });
    await syncPayout(ctx, payoutId);
    return { status: (await ctx.db.get(payoutId))!.status };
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

/** Also run by hand to prove that the payout key can read the balance (docs/DEPLOYMENT.md 4.6). */
export const dailyLedgerCheck = internalAction({
  args: {},
  handler: async (ctx): Promise<{ balance: number | null; drift: number }> => {
    const provider = getPaymentProvider();
    const owed = await ctx.runQuery(internal.payouts.heldNetTotal, {});
    let balance: number;
    try {
      balance = await provider.getBalance();
    } catch (error) {
      console.error(`ledger check could not read balance: ${String(error)}`);
      await ctx.runMutation(internal.payouts.noteBalanceRead, { readable: false });
      return { balance: null, drift: 0 };
    }
    await ctx.runMutation(internal.payouts.noteBalanceRead, { readable: true });
    // The main balance should cover at least what we still owe as net to structures/donors.
    const drift = balance - owed;
    await ctx.runMutation(internal.payouts.recordLedgerCheck, { owed, balance, drift });
    return { balance, drift };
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
