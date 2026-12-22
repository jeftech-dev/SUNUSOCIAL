/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { DAY_MS } from "../lib/config";
import type { Role } from "../lib/types";
import { api, internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import schema from "./schema";

const modules = import.meta.glob("./**/*.ts");
const setup = () => convexTest(schema, modules);
type T = ReturnType<typeof setup>;

const PHONE = "+221770000001";
const NET = 5000;

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});
const mock = (name: string, value: string | undefined) => vi.stubEnv(`MOCK_PAYOUT_${name}`, value);

async function expectAppError(promise: Promise<unknown>, code: string, message?: RegExp) {
  const error = await promise.then(
    () => null,
    (e: unknown) => e,
  );
  expect(error, `expected ${code}`).not.toBeNull();
  const raw = (error as { data?: unknown }).data;
  const data = (typeof raw === "string" ? JSON.parse(raw) : raw) as {
    code?: string;
    message?: string;
  };
  expect(data?.code).toBe(code);
  if (message) expect(data.message).toMatch(message);
}

async function as(t: T, role: Role, { mfa = true } = {}) {
  const userId = await t.run((ctx) =>
    ctx.db.insert("users", { name: `Test ${role}`, role, disabled: false, createdAt: Date.now() }),
  );
  const sessionId = await t.run((ctx) =>
    ctx.db.insert("authSessions", {
      userId,
      expirationTime: Date.now() + DAY_MS,
      ...(mfa ? { mfaVerifiedAt: Date.now() } : {}),
    }),
  );
  return { userId, client: t.withIdentity({ subject: `${userId}|${sessionId}` }) };
}

/** A closed cause with one held donation, its structure, and the release queued. */
async function queuedRelease(t: T) {
  const now = Date.now();
  return await t.run(async (ctx) => {
    const file = await ctx.storage.store(new Blob(["x"]));
    const structureId = await ctx.db.insert("structures", {
      name: "Foyer Jàmm",
      type: "Foyer",
      region: "Dakar",
      commune: "Rufisque",
      contactName: "Awa Diop",
      phone: PHONE,
      email: "jamm@example.sn",
      receiptFileId: file,
      payout: {
        method: "wave",
        accountNumber: PHONE,
        holderName: "Awa Diop",
        phoneVerifiedAt: now,
        verifiedAt: now,
      },
      status: "approved",
      onboardingPhase: 1,
      createdAt: now,
    });
    const causeId = await ctx.db.insert("causes", {
      structureId,
      title: "Cantine scolaire",
      description: "d",
      category: "Alimentation",
      bannerFileId: file,
      endType: "date",
      goalAmount: 1_000_000,
      deadline: now,
      extensionCount: 0,
      urgency: "normal",
      raised: NET,
      donorCount: 1,
      status: "closed",
      fundsReleasedAt: now,
      submittedAt: now,
    });
    const donorId = await ctx.db.insert("users", {
      name: "Donor",
      role: "donor",
      phone: "+221780000002",
      disabled: false,
      createdAt: now,
    });
    const donationId = await ctx.db.insert("donations", {
      causeId,
      donorId,
      amount: NET + 100,
      fee: 100,
      platformFee: 0,
      net: NET,
      method: "wave",
      provider: "mock",
      providerTxnId: "txn",
      status: "held",
      createdAt: now,
    });
    const payoutId = await ctx.db.insert("payouts", {
      kind: "release",
      targetId: causeId,
      amount: NET,
      method: "wave",
      phone: PHONE,
      name: "Awa Diop",
      status: "queued",
      attempts: 0,
      createdAt: now,
    });
    await ctx.db.patch(causeId, { releasePayoutId: payoutId });
    return { structureId, causeId, donationId, payoutId };
  });
}

const drain = (t: T) => t.action(internal.payouts.drainNext, {});
const payoutOf = (t: T, id: Id<"payouts">) =>
  t.run(async (ctx) => (await ctx.db.get(id)) as Doc<"payouts">);
const attemptsOf = (t: T, id: Id<"payouts">) =>
  t.run((ctx) =>
    ctx.db
      .query("payoutAttempts")
      .withIndex("by_payout", (q) => q.eq("payoutId", id))
      .collect(),
  );
const actions = (t: T) =>
  t.run(async (ctx) => (await ctx.db.query("auditLog").collect()).map((r) => r.action));
const alerts = (t: T) =>
  t.run(async (ctx) =>
    (await ctx.db.query("notifications").collect()).filter((n) => n.kind === "payout_alert"),
  );
/** Moves the last send far enough in the past for a retry. */
const age = (t: T, id: Id<"payouts">, ms = 10 * 60_000) =>
  t.run(async (ctx) => {
    const rows = await ctx.db
      .query("payoutAttempts")
      .withIndex("by_payout", (q) => q.eq("payoutId", id))
      .collect();
    for (const row of rows) await ctx.db.patch(row._id, { startedAt: row.startedAt - ms });
  });

/** A release NabooPay created, then reported failed; old enough to be retried. */
async function failedRelease(t: T, mode = "failed") {
  const ids = await queuedRelease(t);
  mock("MODE", mode);
  await drain(t);
  mock("MODE", undefined);
  await age(t, ids.payoutId);
  expect((await payoutOf(t, ids.payoutId)).status).toBe("failed");
  return ids;
}

const REASON = "Compte Wave débloqué";

describe("access", () => {
  it("is for moderators whose session passed the SMS code", async () => {
    const t = setup();
    const { payoutId } = await failedRelease(t);
    for (const { client } of [
      await as(t, "donor"),
      await as(t, "structure"),
      await as(t, "hospital"),
    ]) {
      await expectAppError(client.query(api.payoutReview.list), "FORBIDDEN");
      await expectAppError(client.query(api.payoutReview.count), "FORBIDDEN");
      await expectAppError(client.action(api.payoutReview.recheck, { payoutId }), "FORBIDDEN");
      await expectAppError(
        client.action(api.payoutReview.retry, { payoutId, reason: REASON }),
        "FORBIDDEN",
      );
    }
    const { client: noMfa } = await as(t, "moderator", { mfa: false });
    await expectAppError(
      noMfa.action(api.payoutReview.retry, { payoutId, reason: REASON }),
      "MFA_REQUIRED",
    );
    await expectAppError(t.action(api.payoutReview.recheck, { payoutId }), "UNAUTHENTICATED");
  });

  it("limits the checks per moderator", async () => {
    const t = setup();
    const { payoutId } = await failedRelease(t);
    const { client } = await as(t, "moderator");
    for (let i = 0; i < 10; i++) await client.action(api.payoutReview.recheck, { payoutId });
    await expectAppError(client.action(api.payoutReview.recheck, { payoutId }), "RATE_LIMITED");
  });

  it("lists what needs attention with a masked number", async () => {
    const t = setup();
    const { payoutId } = await failedRelease(t);
    const { client } = await as(t, "moderator");
    const { toReview, inQueue } = await client.query(api.payoutReview.list);
    expect(inQueue).toEqual([]);
    expect(toReview).toHaveLength(1);
    expect(toReview[0]).toMatchObject({
      id: payoutId,
      status: "failed",
      cause: "Cantine scolaire",
      retryBlocker: null,
    });
    expect(JSON.stringify(toReview)).not.toContain("770000001");
    expect(await client.query(api.payoutReview.count)).toBe(1);
  });
});

describe("recheck", () => {
  it("settles a failed payout that NabooPay finally paid, once", async () => {
    const t = setup();
    const { payoutId, donationId, causeId } = await failedRelease(t);
    const { client } = await as(t, "moderator");
    mock("GET_STATUS", "completed");
    expect((await client.action(api.payoutReview.recheck, { payoutId })).verdict).toBe("paid");
    expect((await payoutOf(t, payoutId)).status).toBe("completed");
    expect(await t.run(async (ctx) => (await ctx.db.get(donationId))?.status)).toBe("released");
    const deadlines = () =>
      t.run((ctx) =>
        ctx.db
          .query("proofDeadlines")
          .withIndex("by_cause", (q) => q.eq("causeId", causeId))
          .collect(),
      );
    expect(await deadlines()).toHaveLength(1);
    await expectAppError(client.action(api.payoutReview.recheck, { payoutId }), "CONFLICT");
    await expectAppError(
      client.action(api.payoutReview.retry, { payoutId, reason: REASON }),
      "CONFLICT",
    );
    expect((await actions(t)).filter((a) => a === "funds.release")).toHaveLength(1);
    expect(await actions(t)).toContain("payout.recheck");
  });

  it.each([
    ["nothing listed", {}],
    ["a partial list", { LIST_MODE: "partial", RECONCILE_AMOUNT: "5000" }],
  ])("leaves an unknown payout unknown: %s", async (_label, env) => {
    const t = setup();
    const { payoutId } = await queuedRelease(t);
    mock("MODE", "timeout");
    await drain(t);
    for (const [k, value] of Object.entries(env)) mock(k, value);
    const { client } = await as(t, "moderator");
    expect((await client.action(api.payoutReview.recheck, { payoutId })).verdict).toBe("unproven");
    expect((await payoutOf(t, payoutId)).status).toBe("unknown");
    await expectAppError(
      client.action(api.payoutReview.retry, { payoutId, reason: REASON }),
      "CONFLICT",
    );
    // Neither the crons nor the worker send it again.
    mock("MODE", undefined);
    await t.action(internal.payouts.reconcile, { payoutId });
    await drain(t);
    expect((await payoutOf(t, payoutId)).status).toBe("unknown");
    expect(await attemptsOf(t, payoutId)).toHaveLength(1);
  });

  it("changes nothing when NabooPay does not answer", async () => {
    const t = setup();
    const { payoutId } = await failedRelease(t);
    const { client } = await as(t, "moderator");
    mock("GET_STATUS", "error");
    expect((await client.action(api.payoutReview.recheck, { payoutId })).verdict).toBe(
      "unreadable",
    );
    expect((await payoutOf(t, payoutId)).status).toBe("failed");
    expect(await client.action(api.payoutReview.retry, { payoutId, reason: REASON })).toEqual({
      retried: false,
      verdict: "unreadable",
    });
    expect((await payoutOf(t, payoutId)).status).toBe("failed");
  });

  it("moves an unknown payout found failed to failed, then lets it be retried", async () => {
    const t = setup();
    const { payoutId } = await queuedRelease(t);
    mock("MODE", "server_error");
    await drain(t);
    mock("RECONCILE_AMOUNT", "5000");
    mock("RECONCILE_STATUS", "failed");
    const { client } = await as(t, "moderator");
    expect((await client.action(api.payoutReview.recheck, { payoutId })).verdict).toBe("not_paid");
    expect((await payoutOf(t, payoutId)).status).toBe("failed");
    expect((await attemptsOf(t, payoutId))[0]).toMatchObject({
      outcome: "failed",
      orderId: `mock_recon_${PHONE}`,
    });
    // Too soon: NabooPay could still record something.
    await expectAppError(
      client.action(api.payoutReview.retry, { payoutId, reason: REASON }),
      "CONFLICT",
      /5 minutes/,
    );
  });

  it("does not attribute one failure to either of two identical unknown payouts", async () => {
    const t = setup();
    const { payoutId } = await queuedRelease(t);
    mock("MODE", "timeout");
    await drain(t);
    const second = await t.run(async (ctx) => {
      const { _id, _creationTime, ...row } = (await ctx.db.get(payoutId))!;
      void _id;
      void _creationTime;
      const id = await ctx.db.insert("payouts", { ...row, status: "unknown" });
      await ctx.db.insert("payoutAttempts", {
        payoutId: id,
        number: 1,
        amount: NET,
        method: "wave",
        phone: PHONE,
        startedAt: Date.now(),
        outcome: "unknown",
      });
      return id;
    });
    mock("RECONCILE_AMOUNT", "5000");
    mock("RECONCILE_STATUS", "failed");
    for (const id of [payoutId, second]) {
      await t.action(internal.payouts.reconcile, { payoutId: id });
      expect((await payoutOf(t, id)).status).toBe("unknown");
    }
  });

  it("tells the moderators once about an unknown payout it cannot settle", async () => {
    const t = setup();
    await as(t, "moderator");
    const { payoutId } = await queuedRelease(t);
    mock("MODE", "timeout");
    await drain(t);
    await t.action(internal.payouts.reconcile, { payoutId });
    expect(await alerts(t)).toHaveLength(0); // may still settle by itself
    await age(t, payoutId, 11 * 60_000);
    await t.action(internal.payouts.reconcile, { payoutId });
    await t.action(internal.payouts.reconcile, { payoutId });
    const sent = await alerts(t);
    expect(sent).toHaveLength(1);
    expect(sent[0].link).toBe("/versements");
  });
});

describe("retry", () => {
  it.each(["failed", "fail"])("sends a proven failure again, once (%s)", async (mode) => {
    const t = setup();
    const { payoutId, donationId } = await failedRelease(t, mode);
    const { client, userId } = await as(t, "moderator");
    expect(
      await client.action(api.payoutReview.retry, { payoutId, reason: `  ${REASON} ` }),
    ).toEqual({ retried: true, verdict: "not_paid" });
    expect((await payoutOf(t, payoutId)).status).toBe("queued");
    await drain(t);
    await drain(t);
    const payout = await payoutOf(t, payoutId);
    const attempts = await attemptsOf(t, payoutId);
    expect(payout.status).toBe("completed");
    expect(attempts.map((a) => a.outcome)).toEqual([
      mode === "failed" ? "failed" : "refused",
      "completed",
    ]);
    expect(payout.providerOrderId).toBe(attempts[1].orderId);
    expect(attempts[0].orderId).not.toBe(attempts[1].orderId);
    expect(await t.run(async (ctx) => (await ctx.db.get(donationId))?.status)).toBe("released");
    const log = await t.run((ctx) => ctx.db.query("auditLog").collect());
    const entry = log.find((r) => r.action === "payout.retry");
    expect(entry).toMatchObject({ actorId: userId, details: { reason: REASON } });
  });

  it("needs a reason", async () => {
    const t = setup();
    const { payoutId } = await failedRelease(t);
    const { client } = await as(t, "moderator");
    await expectAppError(
      client.action(api.payoutReview.retry, { payoutId, reason: "  " }),
      "VALIDATION",
    );
    expect((await payoutOf(t, payoutId)).status).toBe("failed");
  });

  it("accepts only one of two simultaneous retries", async () => {
    const t = setup();
    const { payoutId } = await failedRelease(t);
    const a = await as(t, "moderator");
    const b = await as(t, "moderator");
    const results = await Promise.allSettled([
      a.client.action(api.payoutReview.retry, { payoutId, reason: REASON }),
      b.client.action(api.payoutReview.retry, { payoutId, reason: REASON }),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    await Promise.all([drain(t), drain(t)]);
    expect(await attemptsOf(t, payoutId)).toHaveLength(2);
    expect((await actions(t)).filter((x) => x === "payout.retry")).toHaveLength(1);
  });

  it("refuses the confirmation once the payout moved on", async () => {
    const t = setup();
    const { payoutId } = await failedRelease(t);
    const { client } = await as(t, "moderator");
    for (const status of ["queued", "sending", "completed", "unknown", "pending_review"] as const) {
      await t.run((ctx) => ctx.db.patch(payoutId, { status }));
      await expectAppError(
        client.mutation(internal.payoutReview.confirmRetry, { payoutId, reason: REASON }),
        "CONFLICT",
      );
    }
  });

  it("settles instead of sending when the first attempt succeeds after the retry", async () => {
    const t = setup();
    const { payoutId, donationId } = await failedRelease(t);
    const { client } = await as(t, "moderator");
    await client.action(api.payoutReview.retry, { payoutId, reason: REASON });
    mock("GET_STATUS", "completed");
    await drain(t);
    expect((await payoutOf(t, payoutId)).status).toBe("completed");
    expect(await attemptsOf(t, payoutId)).toHaveLength(1); // nothing was sent
    expect(await t.run(async (ctx) => (await ctx.db.get(donationId))?.status)).toBe("released");
  });

  it.each([
    ["is pending again", { GET_STATUS: "pending" }, "pending_review"],
    ["cannot be read", { GET_STATUS: "error" }, "queued"],
    ["has an unexplained twin", { RECONCILE_AMOUNT: "5000" }, "failed"],
    ["cannot be listed in full", { LIST_MODE: "partial" }, "failed"],
    ["cannot be listed", { LIST_MODE: "error" }, "queued"],
  ])("sends nothing if, before sending, the first attempt %s", async (_label, env, status) => {
    const t = setup();
    const { payoutId } = await failedRelease(t);
    const { client } = await as(t, "moderator");
    await client.action(api.payoutReview.retry, { payoutId, reason: REASON });
    for (const [k, value] of Object.entries(env)) mock(k, value);
    await drain(t);
    expect((await payoutOf(t, payoutId)).status).toBe(status);
    expect(await attemptsOf(t, payoutId)).toHaveLength(1);
  });

  it("refuses when an unexplained payout of the same amount reached the number", async () => {
    const t = setup();
    const { payoutId } = await failedRelease(t, "fail");
    const { client } = await as(t, "moderator");
    mock("RECONCILE_AMOUNT", "5000");
    expect(await client.action(api.payoutReview.retry, { payoutId, reason: REASON })).toEqual({
      retried: false,
      verdict: "unproven",
    });
    expect((await payoutOf(t, payoutId)).status).toBe("failed");
  });

  it("allows a payout blocked by 409 answers", async () => {
    const t = setup();
    const { payoutId } = await queuedRelease(t);
    mock("MODE", "conflict");
    for (let i = 0; i < 6; i++) await drain(t);
    mock("MODE", undefined);
    expect((await payoutOf(t, payoutId)).status).toBe("failed");
    await age(t, payoutId);
    const { client } = await as(t, "moderator");
    await client.action(api.payoutReview.retry, { payoutId, reason: REASON });
    await drain(t);
    expect((await payoutOf(t, payoutId)).status).toBe("completed");
  });

  it("waits for a pending account change, then pays the approved account", async () => {
    const t = setup();
    const { payoutId, structureId } = await failedRelease(t);
    const { client } = await as(t, "moderator");
    const account = {
      method: "orange_money" as const,
      accountNumber: "+221780000099",
      holderName: "Awa Diop",
      phoneVerifiedAt: Date.now(),
    };
    await t.run((ctx) => ctx.db.patch(structureId, { payoutPending: account }));
    await expectAppError(
      client.action(api.payoutReview.retry, { payoutId, reason: REASON }),
      "CONFLICT",
      /changement du compte/,
    );
    await t.run((ctx) => ctx.db.patch(structureId, { payoutPending: undefined }));
    await client.action(api.payoutReview.retry, { payoutId, reason: REASON });
    // Requested between the retry and the worker's tick: the payout waits in the queue.
    await t.run((ctx) => ctx.db.patch(structureId, { payoutPending: account }));
    await drain(t);
    expect((await payoutOf(t, payoutId)).status).toBe("queued");
    await t.run((ctx) =>
      ctx.db.patch(structureId, {
        payoutPending: undefined,
        payout: { ...account, verifiedAt: Date.now() },
      }),
    );
    await drain(t);
    expect(await payoutOf(t, payoutId)).toMatchObject({
      status: "completed",
      method: "orange_money",
      phone: "+221780000099",
    });
    const attempts = await attemptsOf(t, payoutId);
    expect(attempts.map((a) => a.phone)).toEqual([PHONE, "+221780000099"]);
    expect(await actions(t)).toContain("payout.recipient_updated");
  });

  it("does not depend on the structure's suspension", async () => {
    const t = setup();
    const { payoutId, structureId } = await failedRelease(t);
    await t.run((ctx) => ctx.db.patch(structureId, { suspendedAt: Date.now() }));
    const { client } = await as(t, "moderator");
    expect((await client.query(api.payoutReview.list)).toReview[0].structureSuspended).toBe(true);
    expect(
      (await client.action(api.payoutReview.retry, { payoutId, reason: REASON })).retried,
    ).toBe(true);
  });

  it("refuses when the donations no longer add up to the payout", async () => {
    const t = setup();
    const { payoutId, donationId } = await failedRelease(t);
    await t.run((ctx) => ctx.db.patch(donationId, { status: "released" }));
    const { client } = await as(t, "moderator");
    await expectAppError(
      client.action(api.payoutReview.retry, { payoutId, reason: REASON }),
      "CONFLICT",
      /dons concernés/,
    );
  });

  it("retries a refund to the number the donor proved", async () => {
    const t = setup();
    const { donationId, payoutId: release } = await queuedRelease(t);
    const refundId = await t.run(async (ctx) => {
      await ctx.db.delete(release);
      await ctx.db.patch(donationId, { refundQueuedAt: Date.now() });
      return await ctx.db.insert("payouts", {
        kind: "refund",
        targetId: donationId,
        amount: NET,
        method: "wave",
        phone: "+221780000055",
        name: "Donor",
        status: "queued",
        attempts: 0,
        createdAt: Date.now(),
      });
    });
    mock("MODE", "failed");
    await drain(t);
    mock("MODE", undefined);
    await age(t, refundId);
    const { client } = await as(t, "moderator");
    await client.action(api.payoutReview.retry, { payoutId: refundId, reason: REASON });
    await drain(t);
    expect(await payoutOf(t, refundId)).toMatchObject({
      status: "completed",
      phone: "+221780000055",
    });
    expect(await t.run(async (ctx) => (await ctx.db.get(donationId))?.status)).toBe("refunded");
  });
});

describe("payouts created before the attempt history", () => {
  const legacy = (t: T, id: Id<"payouts">, row: Partial<Doc<"payouts">>) =>
    t.run((ctx) => ctx.db.patch(id, { createdAt: Date.now() - DAY_MS, ...row }));

  it("retries a failed one only when its order id can be read", async () => {
    const t = setup();
    const { payoutId } = await queuedRelease(t);
    const { client } = await as(t, "moderator");
    await legacy(t, payoutId, { status: "failed", error: "NabooPay POST /payouts → 400" });
    await expectAppError(
      client.action(api.payoutReview.retry, { payoutId, reason: REASON }),
      "CONFLICT",
      /support NabooPay/,
    );
    await legacy(t, payoutId, { providerOrderId: "old" });
    mock("GET_STATUS", "failed");
    expect(
      (await client.action(api.payoutReview.retry, { payoutId, reason: REASON })).retried,
    ).toBe(true);
    expect((await attemptsOf(t, payoutId))[0]).toMatchObject({ orderId: "old", legacy: true });
    await drain(t);
    expect((await payoutOf(t, payoutId)).status).toBe("completed");
  });

  it("does not resend one that the old reconciliation had requeued", async () => {
    const t = setup();
    const { payoutId } = await queuedRelease(t);
    await legacy(t, payoutId, { status: "queued", attempts: 1 });
    await drain(t);
    expect((await payoutOf(t, payoutId)).status).toBe("failed");
    expect((await attemptsOf(t, payoutId)).map((a) => a.outcome)).toEqual(["unknown"]);
  });

  it("polls one that is under review", async () => {
    const t = setup();
    const { payoutId } = await queuedRelease(t);
    await legacy(t, payoutId, { status: "pending_review", providerOrderId: "old" });
    mock("GET_STATUS", "pending");
    await t.action(internal.payouts.pollPendingReview, {});
    expect((await payoutOf(t, payoutId)).status).toBe("pending_review");
    mock("GET_STATUS", "completed");
    await t.action(internal.payouts.pollPendingReview, {});
    expect((await payoutOf(t, payoutId)).status).toBe("completed");
  });
});

describe("safety nets", () => {
  it("turns a dead worker's request into unknown, and requeues one it never sent", async () => {
    const t = setup();
    const { payoutId } = await queuedRelease(t);
    const stale = Date.now() - 20 * 60_000;
    await t.run((ctx) => ctx.db.patch(payoutId, { status: "sending", claimedAt: stale }));
    await t.mutation(internal.payouts.releaseStaleClaims, {});
    expect((await payoutOf(t, payoutId)).status).toBe("queued");

    await t.mutation(internal.payouts.claimNext, {});
    await t.mutation(internal.payouts.startAttempt, { payoutId });
    // A second start for the same request in flight is refused.
    expect(await t.mutation(internal.payouts.startAttempt, { payoutId })).toBeNull();
    await t.mutation(internal.payouts.releaseStaleClaims, {});
    expect((await payoutOf(t, payoutId)).status).toBe("sending"); // still fresh
    await t.run((ctx) => ctx.db.patch(payoutId, { claimedAt: stale }));
    await t.mutation(internal.payouts.releaseStaleClaims, {});
    expect((await payoutOf(t, payoutId)).status).toBe("unknown");
    expect((await attemptsOf(t, payoutId))[0].outcome).toBe("unknown");
  });

  it("reports a second paid order instead of settling twice", async () => {
    const t = setup();
    await as(t, "moderator");
    const { payoutId } = await queuedRelease(t);
    await drain(t);
    const { providerOrderId } = await payoutOf(t, payoutId);
    await t.mutation(internal.payouts.payoutCompleted, {
      payoutId,
      providerOrderId: "other",
      reviewPending: false,
    });
    expect((await payoutOf(t, payoutId)).providerOrderId).toBe(providerOrderId);
    expect(await actions(t)).toContain("payout.duplicate");
    expect((await actions(t)).filter((a) => a === "funds.release")).toHaveLength(1);
    expect(await alerts(t)).toHaveLength(1);
  });

  it("does not let a check touch a request in flight", async () => {
    const t = setup();
    const { payoutId, donationId } = await queuedRelease(t);
    await t.mutation(internal.payouts.claimNext, {});
    await t.mutation(internal.payouts.startAttempt, { payoutId });
    await t.mutation(internal.payouts.applyCheck, {
      payoutId,
      verdict: "paid",
      orderId: "first",
      updates: [],
      source: "moderator",
    });
    expect((await payoutOf(t, payoutId)).status).toBe("sending");
    expect(await t.run(async (ctx) => (await ctx.db.get(donationId))?.status)).toBe("held");
    expect(await actions(t)).toContain("payout.late_success");
  });
});

describe("NabooPay support's answer", () => {
  async function unknownRelease(t: T) {
    const ids = await queuedRelease(t);
    mock("MODE", "timeout");
    await drain(t);
    mock("MODE", undefined);
    await age(t, ids.payoutId);
    return ids;
  }

  it("not paid: allows a retry, with every check still applied", async () => {
    const t = setup();
    const { payoutId } = await unknownRelease(t);
    await t.mutation(internal.payouts.settleFromSupport, {
      payoutId,
      outcome: "not_paid",
      reference: "ticket 1",
    });
    const { client } = await as(t, "moderator");
    mock("RECONCILE_AMOUNT", "5000"); // NabooPay lists a paid twin after all
    expect(
      (await client.action(api.payoutReview.retry, { payoutId, reason: REASON })).retried,
    ).toBe(false);
    mock("RECONCILE_AMOUNT", undefined);
    expect(
      (await client.action(api.payoutReview.retry, { payoutId, reason: REASON })).retried,
    ).toBe(true);
    await drain(t);
    expect((await payoutOf(t, payoutId)).status).toBe("completed");
  });

  it("paid: settles the ledger without sending", async () => {
    const t = setup();
    const { payoutId, donationId } = await unknownRelease(t);
    const settle = (orderId?: string) =>
      t.mutation(internal.payouts.settleFromSupport, {
        payoutId,
        outcome: "paid",
        reference: "ticket 1",
        orderId,
      });
    await expect(settle()).rejects.toThrow("orderId is required");
    await settle("np-1");
    expect((await payoutOf(t, payoutId)).status).toBe("completed");
    expect(await attemptsOf(t, payoutId)).toHaveLength(1);
    expect(await t.run(async (ctx) => (await ctx.db.get(donationId))?.status)).toBe("released");
    await expect(settle("np-1")).rejects.toThrow("only unknown or failed");
  });
});
