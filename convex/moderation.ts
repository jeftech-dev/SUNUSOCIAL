// Moderation decisions. Every function requires a moderator whose session passed the SMS code.
// Sprint 3: the weekly "Coup de cœur" (DB-6). The queues and decisions come in Sprint 5.

import { v } from "convex/values";

import { endConditionOf, percentOf } from "../lib/causes";
import { alertDeadline } from "../lib/bloodSlots";
import { DAY_MS, loadConfig } from "../lib/config";
import { formatDate } from "../lib/dates";
import { formatFCFA } from "../lib/money";
import { fr } from "../lib/strings.fr";
import type { Category, ModerationQueues } from "../lib/types";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, mutation, type MutationCtx, query } from "./_generated/server";
import { logAudit } from "./audit";
import { closeAlertInternal } from "./blood";
import { isListed, structureLoader } from "./lib/causeViews";
import { appError } from "./lib/errors";
import { requireRole } from "./lib/guards";
import { notifyUser } from "./notify";
import { alertModerators, enqueueDonationRefund, enqueuePayout, isReleasable } from "./payouts";
import { fundOutcomeV } from "./validators";

/** Most causes offered by the picker. Active causes last ≤ 30 days, so this is generous. */
const MAX_CANDIDATES = 200;
/** Most rows shown per moderation queue. */
const MAX_QUEUE = 50;

const decisionV = v.union(v.literal("approve"), v.literal("refuse"));

/** The responsible account of a structure/hospital, for decision notifications. */
function structureUser(
  ctx: MutationCtx,
  structureId: Id<"structures">,
): Promise<Doc<"users"> | null> {
  return ctx.db
    .query("users")
    .withIndex("by_structure", (q) => q.eq("structureId", structureId))
    .first();
}

/** Masks a wallet number for the moderator view: only the last 4 digits are shown. */
function maskNumber(value: string): string {
  const tail = value.slice(-4);
  return `•••• ${tail}`;
}

export interface FeaturedCandidate {
  id: Id<"causes">;
  title: string;
  organization: string;
  category: Category;
  percent: number;
  urgent: boolean;
  featured: boolean;
}

/** The causes a moderator can pick as Coup de cœur: every listed cause, soonest deadline first. */
export const featuredCandidates = query({
  args: {},
  handler: async (ctx): Promise<FeaturedCandidate[]> => {
    await requireRole(ctx, "moderator");
    const active = await ctx.db
      .query("causes")
      .withIndex("by_status_deadline", (q) => q.eq("status", "active"))
      .take(MAX_CANDIDATES);
    const structureOf = structureLoader(ctx);
    const candidates: FeaturedCandidate[] = [];
    for (const cause of active) {
      const structure = await structureOf(cause.structureId);
      if (!isListed(cause, structure) || !structure) continue;
      candidates.push({
        id: cause._id,
        title: cause.title,
        organization: structure.name,
        category: cause.category,
        percent: percentOf(cause.raised, cause.goalAmount),
        urgent: cause.urgency === "urgent",
        featured: cause.featuredAt !== undefined,
      });
    }
    return candidates;
  },
});

/**
 * Picks the Coup de cœur de la semaine, replacing the current one, or clears it with `null`.
 * Only one cause is featured at a time (DB-6). It stays until replaced or removed.
 */
export const setFeatured = mutation({
  args: { causeId: v.union(v.id("causes"), v.null()) },
  handler: async (ctx, { causeId }): Promise<{ ok: true; message: string }> => {
    const { user } = await requireRole(ctx, "moderator");

    const cause = causeId === null ? null : await ctx.db.get(causeId);
    if (causeId !== null) {
      const structure = cause && (await ctx.db.get(cause.structureId));
      if (!cause || !isListed(cause, structure)) {
        throw appError("VALIDATION", fr.errors.causeNotEligible, "causeId");
      }
    }

    const current = await ctx.db
      .query("causes")
      .withIndex("by_featured", (q) => q.gt("featuredAt", 0))
      .collect();
    for (const previous of current) {
      if (previous._id !== causeId) await ctx.db.patch(previous._id, { featuredAt: undefined });
    }
    const previousIds = current.map((c) => c._id);

    if (cause) {
      await ctx.db.patch(cause._id, { featuredAt: Date.now() });
      await logAudit(ctx, {
        actorId: user._id,
        action: "featured.set",
        targetTable: "causes",
        targetId: cause._id,
        details: { previous: previousIds },
      });
      return { ok: true, message: fr.featuredPicker.setDone(cause.title) };
    }

    for (const previousId of previousIds) {
      await logAudit(ctx, {
        actorId: user._id,
        action: "featured.clear",
        targetTable: "causes",
        targetId: previousId,
      });
    }
    return { ok: true, message: fr.featuredPicker.clearDone };
  },
});

// ---------------------------------------------------------------------------
// Queues + decisions (Sprint 5, tasks 5–6). Every function requires a moderator.
// ---------------------------------------------------------------------------

/** All the pending work: structures, causes and proofs. Deletions/refunds/payouts: Sprint 6. */
export const queues = query({
  args: {},
  handler: async (ctx): Promise<ModerationQueues> => {
    await requireRole(ctx, "moderator");

    // Collect the full pending set for an honest backlog count, then show only the first MAX_QUEUE.
    // These queues are drained by moderators, so their size is bounded by review throughput (unlike,
    // say, a cause's donations); `count` is the true pending total (API_CONTRACT), not the page length.
    const allStructures = await ctx.db
      .query("structures")
      .withIndex("by_status", (q) => q.eq("status", "pending"))
      .collect();
    const allCauses = await ctx.db
      .query("causes")
      .withIndex("by_status_deadline", (q) => q.eq("status", "pending_review"))
      .collect();
    const allSubmitted = await ctx.db
      .query("proofs")
      .withIndex("by_status", (q) => q.eq("status", "submitted"))
      .collect();
    const allDeletions = await ctx.db
      .query("deletionRequests")
      .withIndex("by_status", (q) => q.eq("status", "pending"))
      .collect();
    const allRefunds = await ctx.db
      .query("refundRequests")
      .withIndex("by_status", (q) => q.eq("status", "pending"))
      .collect();
    const allExtensions = await ctx.db
      .query("extensionRequests")
      .withIndex("by_status", (q) => q.eq("status", "pending"))
      .collect();
    // Any structure with a pending change, in any status — payouts are blocked whenever `payoutPending`
    // is set, so a non-approved structure's change must still reach a moderator. `by_payout_pending`
    // indexes only the structures that have one (payoutPendingAt set), so this is not a full scan.
    const allPayoutChanges = await ctx.db
      .query("structures")
      .withIndex("by_payout_pending", (q) => q.gt("payoutPendingAt", 0))
      .collect();
    const structures = allStructures.slice(0, MAX_QUEUE);
    const causes = allCauses.slice(0, MAX_QUEUE);
    const submitted = allSubmitted.slice(0, MAX_QUEUE);

    const structureOf = structureLoader(ctx);
    const causeItems = [];
    for (const cause of causes) {
      const structure = await structureOf(cause.structureId);
      causeItems.push({
        id: cause._id,
        title: cause.title,
        organization: structure?.name ?? "",
        urgent: cause.urgency === "urgent",
        description: cause.description,
        category: cause.category,
        bannerUrl: await ctx.storage.getUrl(cause.bannerFileId),
        goal: cause.goalAmount,
        endCondition: endConditionOf(cause),
      });
    }

    const proofItems = [];
    for (const proof of submitted) {
      const cause = await ctx.db.get(proof.causeId);
      const items = await ctx.db
        .query("proofItems")
        .withIndex("by_proof", (q) => q.eq("proofId", proof._id))
        .collect();
      proofItems.push({
        id: proof._id,
        cause: cause?.title ?? "",
        flagged: proof.dossierFlags.length > 0 || items.some((i) => i.flagged),
      });
    }

    const deletionItems = [];
    for (const request of allDeletions.slice(0, MAX_QUEUE)) {
      const cause = await ctx.db.get(request.causeId);
      const structure = cause && (await structureOf(cause.structureId));
      deletionItems.push({
        id: request._id,
        causeId: request.causeId,
        cause: cause?.title ?? "",
        organization: structure?.name ?? "",
        raised: cause?.raised ?? 0,
        reason: request.structureReason,
        createdAt: request.createdAt,
      });
    }

    const refundItems = [];
    for (const request of allRefunds.slice(0, MAX_QUEUE)) {
      const donation = await ctx.db.get(request.donationId);
      const cause = donation && (await ctx.db.get(donation.causeId));
      const donor = await ctx.db.get(request.donorId);
      refundItems.push({
        id: request._id,
        donationId: request.donationId,
        cause: cause?.title ?? "",
        donor: donor?.name ?? "",
        amount: donation?.net ?? 0,
        reason: request.reason,
        createdAt: request.createdAt,
      });
    }

    const extensionItems = [];
    for (const request of allExtensions.slice(0, MAX_QUEUE)) {
      const structure = await structureOf(request.structureId);
      let target = "";
      let currentUntil: number | null = null;
      if (request.kind === "cause_deadline") {
        const causeId = ctx.db.normalizeId("causes", request.targetId);
        const cause = causeId && (await ctx.db.get(causeId));
        target = cause?.title ?? "";
        currentUntil = cause?.deadline ?? null;
      } else {
        const deadlineId = ctx.db.normalizeId("proofDeadlines", request.targetId);
        const deadline = deadlineId && (await ctx.db.get(deadlineId));
        const cause = deadline && (await ctx.db.get(deadline.causeId));
        target = cause?.title ?? "";
        currentUntil = deadline?.dueAt ?? null;
      }
      extensionItems.push({
        id: request._id,
        kind: request.kind,
        organization: structure?.name ?? "",
        target,
        currentUntil,
        requestedUntil: request.requestedUntil,
        reason: request.reason,
        createdAt: request.createdAt,
      });
    }

    const payoutChangeItems = allPayoutChanges.slice(0, MAX_QUEUE).map((s) => ({
      id: s._id,
      organization: s.name,
      method: s.payoutPending!.method,
      accountNumber: maskNumber(s.payoutPending!.accountNumber),
      holderName: s.payoutPending!.holderName,
    }));

    const featured = await ctx.db
      .query("causes")
      .withIndex("by_featured", (q) => q.gt("featuredAt", 0))
      .first();

    return {
      structures: {
        count: allStructures.length,
        items: await Promise.all(
          structures.map(async (s) => ({
            id: s._id,
            name: s.name,
            type: s.type,
            region: s.region,
            submittedAt: s.createdAt,
            hasPayout: s.payout !== undefined,
            commune: s.commune,
            contactName: s.contactName,
            phone: s.phone,
            email: s.email,
            receiptNo: s.receiptNo ?? null,
            receiptUrl: await ctx.storage.getUrl(s.receiptFileId),
            payout: s.payout
              ? {
                  method: s.payout.method,
                  accountNumber: maskNumber(s.payout.accountNumber),
                  holderName: s.payout.holderName,
                }
              : null,
          })),
        ),
      },
      causes: { count: allCauses.length, items: causeItems },
      proofs: { count: allSubmitted.length, items: proofItems },
      deletions: { count: allDeletions.length, items: deletionItems },
      refunds: { count: allRefunds.length, items: refundItems },
      extensions: { count: allExtensions.length, items: extensionItems },
      payoutChanges: { count: allPayoutChanges.length, items: payoutChangeItems },
      featured:
        featured?.featuredAt !== undefined
          ? { causeId: featured._id, since: featured.featuredAt }
          : null,
    };
  },
});

/** Approve or refuse a structure's documents and payout account together (DB-3). */
export const decideStructure = mutation({
  args: { structureId: v.id("structures"), decision: decisionV, reason: v.optional(v.string()) },
  handler: async (
    ctx,
    { structureId, decision, reason },
  ): Promise<{ ok: true; status: "approved" | "refused"; message: string }> => {
    const { user } = await requireRole(ctx, "moderator");
    const structure = await ctx.db.get(structureId);
    if (!structure) throw appError("NOT_FOUND", fr.errors.generic, "structureId");
    // Only a structure still pending can be decided (as decideCause/decideProof guard their status),
    // so a replayed or concurrent call can't resurrect a refused structure or re-send its notification.
    if (structure.status !== "pending") {
      throw appError("CONFLICT", fr.errors.structureAlreadyDecided, "structureId");
    }
    const trimmed = reason?.trim();
    if (decision === "refuse" && !trimmed) {
      throw appError("VALIDATION", fr.moderation.refuseReasonRequired, "reason");
    }

    if (decision === "approve") {
      const patch: Partial<Doc<"structures">> = { status: "approved", refusalReason: undefined };
      if (structure.payout && structure.payout.verifiedAt === undefined) {
        patch.payout = { ...structure.payout, verifiedAt: Date.now(), verifiedBy: user._id };
      }
      await ctx.db.patch(structureId, patch);
    } else {
      await ctx.db.patch(structureId, { status: "refused", refusalReason: trimmed });
    }

    await logAudit(ctx, {
      actorId: user._id,
      action: decision === "approve" ? "structure.approve" : "structure.refuse",
      targetTable: "structures",
      targetId: structureId,
      details: trimmed ? { reason: trimmed } : undefined,
    });

    const responsible = await structureUser(ctx, structureId);
    if (responsible) {
      await notifyUser(ctx, {
        userId: responsible._id,
        kind: "structure_decision",
        title:
          decision === "approve"
            ? fr.notifications.structureApprovedTitle
            : fr.notifications.structureRefusedTitle,
        body:
          decision === "approve"
            ? fr.notifications.structureApprovedBody
            : fr.notifications.structureRefusedBody(trimmed!),
        // S09: the approval is one of the "important" events that also go by SMS (DB-7).
        ...(decision === "approve" ? { sms: fr.sms.structureApproved(structure.name) } : {}),
      });
    }
    return decision === "approve"
      ? { ok: true, status: "approved", message: fr.moderation.decided.structureApproved }
      : { ok: true, status: "refused", message: fr.moderation.decided.structureRefused };
  },
});

/** Approve (→ active) or refuse (→ refused, reason required) a cause in moderation. */
export const decideCause = mutation({
  args: { causeId: v.id("causes"), decision: decisionV, reason: v.optional(v.string()) },
  handler: async (
    ctx,
    { causeId, decision, reason },
  ): Promise<{ ok: true; status: "active" | "refused"; message: string }> => {
    const { user } = await requireRole(ctx, "moderator");
    const cause = await ctx.db.get(causeId);
    if (!cause) throw appError("NOT_FOUND", fr.errors.causeNotFound, "causeId");
    if (cause.status !== "pending_review") {
      throw appError("CONFLICT", fr.errors.causeNotEditable, "causeId");
    }
    const trimmed = reason?.trim();
    if (decision === "refuse" && !trimmed) {
      throw appError("VALIDATION", fr.moderation.refuseReasonRequired, "reason");
    }

    if (decision === "approve") {
      await ctx.db.patch(causeId, {
        status: "active",
        approvedAt: Date.now(),
        refusalReason: undefined,
      });
    } else {
      await ctx.db.patch(causeId, { status: "refused", refusalReason: trimmed });
    }

    await logAudit(ctx, {
      actorId: user._id,
      action: decision === "approve" ? "cause.approve" : "cause.refuse",
      targetTable: "causes",
      targetId: causeId,
      details: trimmed ? { reason: trimmed } : undefined,
    });

    const responsible = await structureUser(ctx, cause.structureId);
    if (responsible) {
      await notifyUser(ctx, {
        userId: responsible._id,
        kind: "cause_decision",
        title:
          decision === "approve"
            ? fr.notifications.causeApprovedTitle
            : fr.notifications.causeRefusedTitle,
        body:
          decision === "approve"
            ? fr.notifications.causeApprovedBody(cause.title)
            : fr.notifications.causeRefusedBody(cause.title, trimmed!),
        link: `/structure`,
      });
    }
    return decision === "approve"
      ? { ok: true, status: "active", message: fr.moderation.decided.causeApproved }
      : { ok: true, status: "refused", message: fr.moderation.decided.causeRefused };
  },
});

/**
 * Validate a dossier (→ visible to donors and the public) or escalate it for completion.
 * Escalation (G8 interim: the structure completes and resends within 3 days) only records the
 * request and notifies the structure here; the resubmission flow is deferred.
 */
export const decideProof = mutation({
  args: {
    proofId: v.id("proofs"),
    decision: v.union(v.literal("validate"), v.literal("escalate")),
    reason: v.optional(v.string()),
  },
  handler: async (
    ctx,
    { proofId, decision, reason },
  ): Promise<{ ok: true; status: "validated" | "escalated"; message: string }> => {
    const { user } = await requireRole(ctx, "moderator");
    const proof = await ctx.db.get(proofId);
    if (!proof) throw appError("NOT_FOUND", fr.errors.generic, "proofId");
    if (proof.status !== "submitted") {
      throw appError("CONFLICT", fr.errors.proofAlreadySubmitted, "proofId");
    }
    const cause = await ctx.db.get(proof.causeId);
    const title = cause?.title ?? "";

    if (decision === "escalate") {
      const trimmed = reason?.trim();
      if (!trimmed) throw appError("VALIDATION", fr.moderation.decisionReasonRequired, "reason");
      await ctx.db.patch(proofId, { status: "escalated" });
      await logAudit(ctx, {
        actorId: user._id,
        action: "proof.escalate",
        targetTable: "proofs",
        targetId: proofId,
        details: { reason: trimmed },
      });
      const responsible = await structureUser(ctx, proof.structureId);
      if (responsible) {
        await notifyUser(ctx, {
          userId: responsible._id,
          kind: "proof_published",
          title: fr.notifications.proofEscalatedTitle,
          body: fr.notifications.proofEscalatedBody(title, trimmed),
        });
      }
      return { ok: true, status: "escalated", message: fr.moderation.decided.proofEscalated };
    }

    // Validate: publish to donors and the public, mark the proof deadline met.
    await ctx.db.patch(proofId, { status: "validated", validatedAt: Date.now() });
    const deadline = await ctx.db
      .query("proofDeadlines")
      .withIndex("by_cause", (q) => q.eq("causeId", proof.causeId))
      .unique();
    if (deadline && deadline.metAt === undefined) {
      await ctx.db.patch(deadline._id, { metAt: Date.now() });
    }
    await logAudit(ctx, {
      actorId: user._id,
      action: "proof.validate",
      targetTable: "proofs",
      targetId: proofId,
    });

    // Notify the structure now; fan out to the donors in a scheduled batch job so a cause with many
    // donations never loads every donation into (or writes every notification from) this one mutation.
    const responsible = await structureUser(ctx, proof.structureId);
    if (responsible) {
      await notifyUser(ctx, {
        userId: responsible._id,
        kind: "proof_published",
        title: fr.notifications.proofValidatedTitle,
        body: fr.notifications.proofValidatedBody(title),
      });
    }
    await ctx.scheduler.runAfter(0, internal.moderation.notifyCauseDonors, {
      causeId: proof.causeId,
      title,
    });
    return { ok: true, status: "validated", message: fr.moderation.decided.proofValidated };
  },
});

/** Donation rows scanned per `notifyCauseDonors` batch before it reschedules itself. */
const DONOR_NOTIFY_BATCH = 200;

/**
 * Notifies every donor of a cause that a reception dossier was published (one in-app notification per
 * donor who has a held/released donation). Pages through the `by_cause_donor` index — ordered by
 * donorId, so a donor's rows are contiguous — and reschedules itself until the cause is exhausted,
 * keeping each transaction bounded regardless of how many donations the cause received.
 */
export const notifyCauseDonors = internalMutation({
  args: {
    causeId: v.id("causes"),
    title: v.string(),
    afterDonor: v.optional(v.id("users")),
    /** When set, a cause-deadline extension to this date is announced instead of a published proof. */
    extendedUntil: v.optional(v.number()),
  },
  handler: async (ctx, { causeId, title, afterDonor, extendedUntil }): Promise<void> => {
    const rows = await ctx.db
      .query("donations")
      .withIndex("by_cause_donor", (q) =>
        afterDonor ? q.eq("causeId", causeId).gt("donorId", afterDonor) : q.eq("causeId", causeId),
      )
      .take(DONOR_NOTIFY_BATCH + 1);
    if (rows.length === 0) return;
    const hasMore = rows.length > DONOR_NOTIFY_BATCH;
    const lastDonor = rows[rows.length - 1].donorId;
    // When more rows remain, defer the trailing donor: their rows may continue into the next page, so
    // re-process them there (the cursor is strictly-after the last *complete* donor). The one exception
    // is a single donor filling the whole page, handled below so we always make progress.
    const complete = hasMore ? rows.filter((r) => r.donorId !== lastDonor) : rows;

    const notify = (donorId: Id<"users">) =>
      extendedUntil !== undefined
        ? notifyUser(ctx, {
            userId: donorId,
            kind: "extension_decision",
            title: fr.notifications.extensionApprovedTitle,
            body: fr.notifications.extensionDonorBody(title, formatDate(extendedUntil)),
            link: `/causes/${causeId}`,
          })
        : notifyUser(ctx, {
            userId: donorId,
            kind: "proof_published",
            title: fr.notifications.proofPublishedTitle,
            body: fr.notifications.proofPublishedBody(title),
            link: `/causes/${causeId}`,
            sms: fr.sms.proofPublished(title),
          });

    let i = 0;
    let lastComplete: Id<"users"> | null = null;
    while (i < complete.length) {
      const donorId = complete[i].donorId;
      let qualifies = false;
      while (i < complete.length && complete[i].donorId === donorId) {
        if (complete[i].status === "held" || complete[i].status === "released") qualifies = true;
        i++;
      }
      if (qualifies) await notify(donorId);
      lastComplete = donorId;
    }

    if (!hasMore) return;
    if (lastComplete === null) {
      // The whole page is one donor: decide from the rows we have and advance past them.
      if (rows.some((r) => r.status === "held" || r.status === "released")) await notify(lastDonor);
      lastComplete = lastDonor;
    }
    await ctx.scheduler.runAfter(0, internal.moderation.notifyCauseDonors, {
      causeId,
      title,
      afterDonor: lastComplete,
      extendedUntil,
    });
  },
});

// ---------------------------------------------------------------------------
// Deletions (DT-24) and refunds (DT-7)
// ---------------------------------------------------------------------------

const deletionDecisionV = v.union(v.literal("approve"), v.literal("maintain"));

/**
 * Arbitrates a structure's deletion request (S14). `maintain` keeps the cause and tells the
 * structure why. `approve` deletes the cause and settles the funds per `fundOutcome`: `refund`
 * returns each donor's net, `payout` releases the lump sum to the structure (which then owes a proof,
 * DT-25). The reason is recorded and shown to the structure and the donors (DoD).
 */
export const decideDeletion = mutation({
  args: {
    requestId: v.id("deletionRequests"),
    decision: deletionDecisionV,
    reason: v.string(),
    fundOutcome: v.optional(fundOutcomeV),
  },
  handler: async (ctx, { requestId, decision, reason, fundOutcome }): Promise<{ ok: true }> => {
    const { user } = await requireRole(ctx, "moderator");
    const request = await ctx.db.get(requestId);
    if (!request) throw appError("NOT_FOUND", fr.errors.generic, "requestId");
    if (request.status !== "pending") {
      throw appError("CONFLICT", fr.errors.deletionAlreadyDecided, "requestId");
    }
    const trimmed = reason.trim();
    if (!trimmed) throw appError("VALIDATION", fr.moderation.decisionReasonRequired, "reason");
    const cause = await ctx.db.get(request.causeId);
    if (!cause) throw appError("NOT_FOUND", fr.errors.causeNotFound, "requestId");
    const responsible = await structureUser(ctx, cause.structureId);

    if (decision === "maintain") {
      await ctx.db.patch(requestId, {
        status: "maintained",
        moderatorReason: trimmed,
        decidedBy: user._id,
      });
      await logAudit(ctx, {
        actorId: user._id,
        action: "deletion.maintain",
        targetTable: "deletionRequests",
        targetId: requestId,
        details: { reason: trimmed },
      });
      if (responsible) {
        await notifyUser(ctx, {
          userId: responsible._id,
          kind: "deletion_decision",
          title: fr.notifications.deletionMaintainedTitle,
          body: fr.notifications.deletionMaintainedBody(cause.title, trimmed),
          link: "/structure",
        });
      }
      return { ok: true };
    }

    // Approve: the cause is deleted; the funds are refunded or paid out.
    if (!fundOutcome) throw appError("VALIDATION", fr.errors.fundOutcomeRequired, "fundOutcome");
    // Re-check the cause's *current* state: it may have been released (or deleted) since the
    // request was made. Its held donations are then already promised to a payout in flight, and
    // settling them again would pay the same money twice. The moderator can only maintain it.
    if (cause.status === "deleted" || cause.fundsReleasedAt !== undefined) {
      throw appError("CONFLICT", fr.errors.deletionFundsReleased, "requestId");
    }
    const structure = await ctx.db.get(cause.structureId);
    if (fundOutcome === "payout") {
      if (!structure?.payout) throw appError("CONFLICT", fr.errors.payoutRequired, "fundOutcome");
      if (structure.payoutPending !== undefined) {
        throw appError("CONFLICT", fr.errors.payoutChangePending, "fundOutcome");
      }
    }
    await ctx.db.patch(requestId, {
      status: "approved",
      fundOutcome,
      moderatorReason: trimmed,
      decidedBy: user._id,
    });

    if (fundOutcome === "payout") {
      const donations = await ctx.db
        .query("donations")
        .withIndex("by_cause", (q) => q.eq("causeId", cause._id))
        .collect();
      // Late-flagged and refund-queued donations go back to the donor, never to the structure —
      // exclude them from the payout, exactly as releaseCause does.
      const total = donations.filter(isReleasable).reduce((sum, d) => sum + d.net, 0);
      await ctx.db.patch(cause._id, { status: "deleted", fundsReleasedAt: Date.now() });
      if (total > 0 && structure?.payout) {
        const payoutId = await enqueuePayout(ctx, {
          kind: "release",
          targetId: cause._id,
          amount: total,
          method: structure.payout.method,
          phone: structure.payout.accountNumber,
          name: structure.payout.holderName,
        });
        await ctx.db.patch(cause._id, { releasePayoutId: payoutId });
      }
    } else {
      await ctx.db.patch(cause._id, { status: "deleted" });
    }

    await logAudit(ctx, {
      actorId: user._id,
      action: "deletion.approve",
      targetTable: "deletionRequests",
      targetId: requestId,
      details: { causeId: cause._id, fundOutcome, reason: trimmed },
    });
    if (responsible) {
      await notifyUser(ctx, {
        userId: responsible._id,
        kind: "deletion_decision",
        title: fr.notifications.deletionApprovedTitle,
        body: fr.notifications.deletionApprovedBody(cause.title, trimmed),
        link: "/structure",
      });
    }
    // Refund donors and/or notify them in a bounded, self-rescheduling batch.
    await ctx.scheduler.runAfter(0, internal.moderation.settleDeletedCause, {
      causeId: cause._id,
      outcome: fundOutcome,
    });
    return { ok: true };
  },
});

/**
 * Queues the refund of one held donation of a deleted cause. The deletion decision also settles the
 * donor's own request: a pending or rejected one becomes a refund to the number it names, so it can
 * no longer be decided and no donor is left with funds held on a deleted cause. Returns false (and
 * alerts the moderators) when there is no number to pay.
 */
async function refundDeletedDonation(
  ctx: MutationCtx,
  donation: Doc<"donations">,
): Promise<boolean> {
  const donor = await ctx.db.get(donation.donorId);
  const existing = await ctx.db
    .query("refundRequests")
    .withIndex("by_donation", (q) => q.eq("donationId", donation._id))
    .unique();
  const phone = existing?.receivingPhone ?? donor?.phone;
  if (!phone) {
    await logAudit(ctx, {
      action: "refund.no_phone",
      targetTable: "donations",
      targetId: donation._id,
      details: { reason: "cause_deleted" },
    });
    await alertModerators(ctx, fr.notifications.refundNoPhoneDetail(formatFCFA(donation.net)));
    return false;
  }
  // The deletion decision already settled this refund: record the request as refunded (not
  // pending), so it never appears in the moderation queue. completeRefund confirms it on landing.
  const payoutId = await enqueueDonationRefund(ctx, donation, {
    phone,
    name: donor?.name ?? fr.common.donorFallbackName,
  });
  if (existing) {
    await ctx.db.patch(existing._id, { status: "refunded", refundAmount: donation.net, payoutId });
  } else {
    await ctx.db.insert("refundRequests", {
      donationId: donation._id,
      donorId: donation.donorId,
      reason: "cause_deleted",
      status: "refunded",
      receivingPhone: phone,
      refundAmount: donation.net,
      payoutId,
      createdAt: Date.now(),
    });
  }
  return true;
}

/** Donations settled per `settleDeletedCause` batch before it reschedules itself. */
const DELETION_SETTLE_BATCH = 100;

/**
 * Settles the donations of a deleted cause: on `refund`, queues a net refund payout per held donation
 * and notifies each donor. A donor's own refund request (pending or rejected) is settled by the
 * deletion; a donation whose refund is already queued is not queued again. A donor who cannot be
 * refunded (no number) is told the moderation will contact them, and the moderators are alerted.
 * Pages the cause's donations so a cause with many gifts never settles in one oversized transaction.
 */
export const settleDeletedCause = internalMutation({
  args: {
    causeId: v.id("causes"),
    outcome: fundOutcomeV,
    cursor: v.optional(v.union(v.string(), v.null())),
  },
  handler: async (ctx, { causeId, outcome, cursor }): Promise<void> => {
    const cause = await ctx.db.get(causeId);
    if (!cause) return;
    const result = await ctx.db
      .query("donations")
      .withIndex("by_cause", (q) => q.eq("causeId", causeId))
      .paginate({ cursor: cursor ?? null, numItems: DELETION_SETTLE_BATCH });

    for (const donation of result.page) {
      // Late-flagged donations are always refunded to the donor by lateRefundDue, whatever the
      // deletion outcome — skip them here so they are neither paid out nor double-refunded.
      if (donation.status !== "held" || donation.lateRefundFlaggedAt !== undefined) continue;
      let body = fr.notifications.deletionDonorPayoutBody(cause.title);
      let refunding = false;
      if (outcome === "refund") {
        refunding =
          donation.refundQueuedAt !== undefined || (await refundDeletedDonation(ctx, donation));
        body = refunding
          ? fr.notifications.deletionDonorRefundBody(cause.title, formatFCFA(donation.net))
          : fr.notifications.deletionDonorRefundManualBody(cause.title, formatFCFA(donation.net));
      }
      await notifyUser(ctx, {
        userId: donation.donorId,
        kind: "deletion_decision",
        title: fr.notifications.deletionApprovedTitle,
        body,
        link: "/profil",
        // S17: a refunded donor is also told by SMS.
        ...(refunding
          ? { sms: fr.sms.causeDeletedRefund(cause.title, formatFCFA(donation.net)) }
          : {}),
      });
    }

    if (!result.isDone) {
      await ctx.scheduler.runAfter(0, internal.moderation.settleDeletedCause, {
        causeId,
        outcome,
        cursor: result.continueCursor,
      });
    }
  },
});

/** Approves (net payout) or rejects a donor's refund request (S12, DT-7). The decision is final. */
export const decideRefund = mutation({
  args: {
    requestId: v.id("refundRequests"),
    decision: v.union(v.literal("refunded"), v.literal("rejected")),
  },
  handler: async (ctx, { requestId, decision }): Promise<{ ok: true; refundAmount?: number }> => {
    const { user } = await requireRole(ctx, "moderator");
    const request = await ctx.db.get(requestId);
    if (!request) throw appError("NOT_FOUND", fr.errors.generic, "requestId");
    if (request.status !== "pending") {
      throw appError("CONFLICT", fr.errors.refundAlreadyDecided, "requestId");
    }
    const donation = await ctx.db.get(request.donationId);
    if (!donation) throw appError("NOT_FOUND", fr.errors.donationNotFound, "requestId");
    const cause = await ctx.db.get(donation.causeId);
    const title = cause?.title ?? "";

    if (decision === "rejected") {
      await ctx.db.patch(requestId, { status: "rejected", decidedBy: user._id });
      await logAudit(ctx, {
        actorId: user._id,
        action: "refund.reject",
        targetTable: "refundRequests",
        targetId: requestId,
      });
      await notifyUser(ctx, {
        userId: request.donorId,
        kind: "refund_decision",
        title: fr.notifications.refundRejectedTitle,
        body: fr.notifications.refundRejectedBody(title),
        link: "/profil",
      });
      return { ok: true };
    }

    // Approve: only while the funds are still held *and* not promised elsewhere. Once the cause's
    // release is queued (`fundsReleasedAt`) its held donations are in that payout, and a refund
    // already queued or flagged for this donation is on its way: approving would pay twice.
    if (
      donation.status !== "held" ||
      donation.lateRefundFlaggedAt !== undefined ||
      donation.refundQueuedAt !== undefined ||
      !cause ||
      cause.fundsReleasedAt !== undefined
    ) {
      throw appError("CONFLICT", fr.errors.refundNotEligible, "requestId");
    }
    const amount = donation.net;
    const donor = await ctx.db.get(request.donorId);
    const payoutId = await enqueueDonationRefund(ctx, donation, {
      phone: request.receivingPhone,
      name: donor?.name ?? fr.common.donorFallbackName,
    });
    await ctx.db.patch(requestId, {
      status: "refunded",
      refundAmount: amount,
      decidedBy: user._id,
      payoutId,
    });
    // S20: the refunded gift stops counting toward the cause (`raised` is the net received). The counters
    // are display only (releases sum `isReleasable` donations), and a refund payout that fails keeps
    // `refundQueuedAt`, so the donation stays out of the cause for manual handling: no restore needed.
    // A goal cause already closed keeps its status even if `raised` now falls under the goal.
    const siblings = await ctx.db
      .query("donations")
      .withIndex("by_cause_donor", (q) =>
        q.eq("causeId", donation.causeId).eq("donorId", donation.donorId),
      )
      .collect();
    const donorStillCounted = siblings.some(
      (d) =>
        d._id !== donation._id &&
        (d.status === "held" || d.status === "released") &&
        d.refundQueuedAt === undefined &&
        d.lateRefundFlaggedAt === undefined,
    );
    await ctx.db.patch(cause._id, {
      raised: Math.max(0, cause.raised - donation.net),
      donorCount: Math.max(0, cause.donorCount - (donorStillCounted ? 0 : 1)),
    });
    await logAudit(ctx, {
      actorId: user._id,
      action: "refund.approve",
      targetTable: "refundRequests",
      targetId: requestId,
      details: { amount },
    });
    await notifyUser(ctx, {
      userId: request.donorId,
      kind: "refund_decision",
      title: fr.notifications.refundApprovedTitle,
      body: fr.notifications.refundApprovedBody(title, formatFCFA(amount)),
      link: "/profil",
      sms: fr.sms.refundApproved(title, formatFCFA(amount)),
    });
    return { ok: true, refundAmount: amount };
  },
});

// ---------------------------------------------------------------------------
// Extensions (DT-30) and payout-account changes (DT-5)
// ---------------------------------------------------------------------------

/**
 * Approves or refuses an extension request (DT-30). Approval moves the cause deadline (and bumps
 * `extensionCount`) or the proof deadline to the requested date; the cause's donors are notified of a
 * longer hold. The requested date was validated against MAX_EXTENSION_DAYS when the request was made.
 */
export const decideExtension = mutation({
  args: {
    requestId: v.id("extensionRequests"),
    decision: decisionV,
    reason: v.optional(v.string()),
  },
  handler: async (
    ctx,
    { requestId, decision, reason },
  ): Promise<{ ok: true; newDate?: number }> => {
    const { user } = await requireRole(ctx, "moderator");
    const request = await ctx.db.get(requestId);
    if (!request) throw appError("NOT_FOUND", fr.errors.generic, "requestId");
    if (request.status !== "pending") {
      throw appError("CONFLICT", fr.errors.extensionAlreadyDecided, "requestId");
    }
    const trimmed = reason?.trim();
    if (decision === "refuse" && !trimmed) {
      throw appError("VALIDATION", fr.moderation.refuseReasonRequired, "reason");
    }
    const responsible = await structureUser(ctx, request.structureId);

    if (decision === "refuse") {
      await ctx.db.patch(requestId, {
        status: "refused",
        moderatorReason: trimmed,
        decidedBy: user._id,
      });
      await logAudit(ctx, {
        actorId: user._id,
        action: "extension.refuse",
        targetTable: "extensionRequests",
        targetId: requestId,
        details: { reason: trimmed },
      });
      if (responsible) {
        await notifyUser(ctx, {
          userId: responsible._id,
          kind: "extension_decision",
          title: fr.notifications.extensionRefusedTitle,
          body: fr.notifications.extensionRefusedBody(trimmed!),
          link: "/structure",
        });
      }
      return { ok: true };
    }

    // Approve: move the target deadline to the requested date. The request was validated when it was
    // made, but the target may have changed since (closed, deleted, or already extended past this
    // date). Re-check against the *current* state so approval can never move a deadline backwards or
    // reopen/extend a target that is no longer eligible (TOCTOU, DT-30).
    const maxDays = loadConfig(process.env).maxExtensionDays;
    const newDate = request.requestedUntil;
    if (request.kind === "cause_deadline") {
      const causeId = ctx.db.normalizeId("causes", request.targetId);
      const cause = causeId && (await ctx.db.get(causeId));
      if (!cause) throw appError("NOT_FOUND", fr.errors.causeNotFound, "requestId");
      if (
        cause.status !== "active" ||
        newDate <= cause.deadline ||
        newDate > cause.deadline + maxDays * DAY_MS
      ) {
        throw appError("CONFLICT", fr.errors.extensionStale, "requestId");
      }
      await ctx.db.patch(cause._id, {
        deadline: newDate,
        extensionCount: cause.extensionCount + 1,
      });
      await ctx.scheduler.runAfter(0, internal.moderation.notifyCauseDonors, {
        causeId: cause._id,
        title: cause.title,
        extendedUntil: newDate,
      });
    } else {
      const deadlineId = ctx.db.normalizeId("proofDeadlines", request.targetId);
      const deadline = deadlineId && (await ctx.db.get(deadlineId));
      if (!deadline) throw appError("NOT_FOUND", fr.errors.generic, "requestId");
      if (
        deadline.metAt !== undefined ||
        newDate <= deadline.dueAt ||
        newDate > deadline.dueAt + maxDays * DAY_MS
      ) {
        throw appError("CONFLICT", fr.errors.extensionStale, "requestId");
      }
      await ctx.db.patch(deadline._id, { dueAt: newDate });
    }
    await ctx.db.patch(requestId, {
      status: "approved",
      moderatorReason: trimmed,
      decidedBy: user._id,
    });
    await logAudit(ctx, {
      actorId: user._id,
      action: "extension.approve",
      targetTable: "extensionRequests",
      targetId: requestId,
      details: { kind: request.kind, newDate },
    });
    if (responsible) {
      await notifyUser(ctx, {
        userId: responsible._id,
        kind: "extension_decision",
        title: fr.notifications.extensionApprovedTitle,
        body: fr.notifications.extensionApprovedBody(formatDate(newDate)),
        link: "/structure",
      });
    }
    return { ok: true, newDate };
  },
});

/**
 * Approves or refuses a requested payout-account change (DT-5). Approval moves `payoutPending` into
 * the live `payout` (stamped verified) and unblocks payouts; refusal clears the pending change and
 * keeps the old account. Either way the structure is notified and the decision is audit-logged.
 */
export const decidePayoutAccount = mutation({
  args: { structureId: v.id("structures"), decision: decisionV, reason: v.optional(v.string()) },
  handler: async (ctx, { structureId, decision, reason }): Promise<{ ok: true }> => {
    const { user } = await requireRole(ctx, "moderator");
    const structure = await ctx.db.get(structureId);
    if (!structure) throw appError("NOT_FOUND", fr.errors.generic, "structureId");
    if (!structure.payoutPending) {
      throw appError("CONFLICT", fr.errors.noPayoutChangePending, "structureId");
    }
    const trimmed = reason?.trim();
    if (decision === "refuse" && !trimmed) {
      throw appError("VALIDATION", fr.moderation.refuseReasonRequired, "reason");
    }

    if (decision === "approve") {
      await ctx.db.patch(structureId, {
        payout: { ...structure.payoutPending, verifiedAt: Date.now(), verifiedBy: user._id },
        payoutPending: undefined,
        payoutPendingAt: undefined,
      });
    } else {
      await ctx.db.patch(structureId, { payoutPending: undefined, payoutPendingAt: undefined });
    }
    await logAudit(ctx, {
      actorId: user._id,
      action: decision === "approve" ? "payout.change_approve" : "payout.change_refuse",
      targetTable: "structures",
      targetId: structureId,
      details: trimmed ? { reason: trimmed } : undefined,
    });
    const responsible = await structureUser(ctx, structureId);
    if (responsible) {
      await notifyUser(ctx, {
        userId: responsible._id,
        kind: "payout_account_decision",
        title:
          decision === "approve"
            ? fr.notifications.payoutApprovedTitle
            : fr.notifications.payoutRefusedTitle,
        body:
          decision === "approve"
            ? fr.notifications.payoutApprovedBody
            : fr.notifications.payoutRefusedBody(trimmed!),
        link: "/structure",
      });
    }
    return { ok: true };
  },
});

/** Most alerts listed on the moderation page per tab. */
const MAX_ALERTS = 100;

/** Every blood alert (DT-26): open ones first, with the hospital's moderator-closed count. */
export const alerts = query({
  args: {},
  handler: async (ctx) => {
    await requireRole(ctx, "moderator");
    const now = Date.now();
    const open = await ctx.db
      .query("bloodAlerts")
      .withIndex("by_closed", (q) => q.eq("closed", false))
      .order("desc")
      .take(MAX_ALERTS);
    const closed = await ctx.db
      .query("bloodAlerts")
      .withIndex("by_closed", (q) => q.eq("closed", true))
      .order("desc")
      .take(MAX_ALERTS);
    const moderatorClosed = new Map<Id<"structures">, number>();
    for (const alert of closed) {
      if (alert.closedByModerator) {
        moderatorClosed.set(alert.hospitalId, (moderatorClosed.get(alert.hospitalId) ?? 0) + 1);
      }
    }
    const rows = [];
    for (const alert of [...open, ...closed]) {
      const hospital = await ctx.db.get(alert.hospitalId);
      rows.push({
        _id: alert._id,
        hospitalName: hospital?.name ?? "",
        level: alert.level,
        bloodTypes: alert.bloodTypes,
        anyType: alert.anyType ?? false,
        targetCommunes: alert.targetCommunes,
        unitsNeeded: alert.unitsNeeded,
        unitsCollected: alert.unitsCollected,
        // Active responses: still expected plus already confirmed (one unit each).
        respondersCount: (alert.pendingResponders ?? 0) + alert.unitsCollected,
        closed: alert.closed || now >= alertDeadline(alert),
        closeReason: alert.closeReason ?? null,
        closedByModerator: alert.closedByModerator ?? false,
        // Interim (G13): shown to the moderator; no automatic review.
        hospitalModeratorClosedCount: moderatorClosed.get(alert.hospitalId) ?? 0,
        createdAt: alert.createdAt,
      });
    }
    return rows;
  },
});

/** Closes an abusive or mistaken alert. Interim (G13): the reason is required and sent to the hospital. */
export const closeAlert = mutation({
  args: { alertId: v.id("bloodAlerts"), reason: v.string() },
  handler: async (ctx, { alertId, reason }) => {
    const { user } = await requireRole(ctx, "moderator");
    const trimmed = reason.trim();
    if (trimmed.length === 0) {
      throw appError("VALIDATION", fr.errors.closeReasonRequired, "reason");
    }
    const alert = await ctx.db.get(alertId);
    if (!alert) throw appError("NOT_FOUND", fr.errors.alertNotFound);
    if (alert.closed) throw appError("CONFLICT", fr.errors.alertClosed);
    await closeAlertInternal(ctx, alert, { by: user._id, reason: trimmed, moderator: true });
    await logAudit(ctx, {
      actorId: user._id,
      action: "blood.alert.close",
      targetTable: "bloodAlerts",
      targetId: alertId,
      details: { reason: trimmed },
    });
    const responsible = await structureUser(ctx, alert.hospitalId);
    if (responsible) {
      await notifyUser(ctx, {
        userId: responsible._id,
        kind: "blood_alert_closed",
        title: fr.notifications.bloodModeratorClosedTitle,
        body: fr.notifications.bloodModeratorClosedBody(trimmed),
        link: "/hopital",
      });
    }
    return { ok: true };
  },
});
