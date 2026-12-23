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
type Client = Awaited<ReturnType<typeof as>>["client"];

const itemOf = async (client: Client, payoutId: Id<"payouts">) => {
  const { toReview, inQueue } = await client.query(api.payoutReview.list);
  return [...toReview, ...inQueue].find((p) => p.id === payoutId);
};
/** Retries as the screen does: with the recipient the moderator sees at that moment. */
async function retry(client: Client, payoutId: Id<"payouts">, reason = REASON) {
  const target = await itemOf(client, payoutId).then(
    (item) => item?.target.version ?? "",
    () => "", // not a moderator
  );
  return await client.action(api.payoutReview.retry, { payoutId, reason, target });
}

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
      await expectAppError(retry(client, payoutId), "FORBIDDEN");
    }
    const { client: noMfa } = await as(t, "moderator", { mfa: false });
    await expectAppError(retry(noMfa, payoutId), "MFA_REQUIRED");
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
    await expectAppError(retry(client, payoutId), "CONFLICT");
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
    await expectAppError(retry(client, payoutId), "CONFLICT");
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
    expect(await retry(client, payoutId)).toEqual({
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
    await expectAppError(retry(client, payoutId), "CONFLICT", /5 minutes/);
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
    expect(await retry(client, payoutId, `  ${REASON} `)).toEqual({
      retried: true,
      verdict: "not_paid",
    });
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
    await expectAppError(retry(client, payoutId, "  "), "VALIDATION");
    expect((await payoutOf(t, payoutId)).status).toBe("failed");
  });

  it("accepts only one of two simultaneous retries", async () => {
    const t = setup();
    const { payoutId } = await failedRelease(t);
    const a = await as(t, "moderator");
    const b = await as(t, "moderator");
    const results = await Promise.allSettled([
      retry(a.client, payoutId),
      retry(b.client, payoutId),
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
        client.mutation(internal.payoutReview.confirmRetry, {
          payoutId,
          reason: REASON,
          target: "",
        }),
        "CONFLICT",
      );
    }
  });

  it("settles instead of sending when the first attempt succeeds after the retry", async () => {
    const t = setup();
    const { payoutId, donationId } = await failedRelease(t);
    const { client } = await as(t, "moderator");
    await retry(client, payoutId);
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
    await retry(client, payoutId);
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
    expect(await retry(client, payoutId)).toEqual({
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
    await retry(client, payoutId);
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
    await expectAppError(retry(client, payoutId), "CONFLICT", /changement du compte/);
    await t.run((ctx) => ctx.db.patch(structureId, { payoutPending: undefined }));
    await retry(client, payoutId);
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
    expect((await retry(client, payoutId)).retried).toBe(true);
  });

  it("refuses when the donations no longer add up to the payout", async () => {
    const t = setup();
    const { payoutId, donationId } = await failedRelease(t);
    await t.run((ctx) => ctx.db.patch(donationId, { status: "released" }));
    const { client } = await as(t, "moderator");
    await expectAppError(retry(client, payoutId), "CONFLICT", /dons concernés/);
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
    await retry(client, refundId);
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
    await expectAppError(retry(client, payoutId), "CONFLICT", /support NabooPay/);
    await legacy(t, payoutId, { providerOrderId: "old" });
    mock("GET_STATUS", "failed");
    expect((await retry(client, payoutId)).retried).toBe(true);
    expect((await attemptsOf(t, payoutId))[0]).toMatchObject({ orderId: "old", legacy: true });
    await drain(t);
    expect((await payoutOf(t, payoutId)).status).toBe("completed");
  });

  it("does not resend one that the old reconciliation had requeued", async () => {
    const t = setup();
    const { payoutId } = await queuedRelease(t);
    await legacy(t, payoutId, { status: "queued", attempts: 1 });
    await drain(t);
    expect((await payoutOf(t, payoutId)).status).toBe("unknown");
    expect((await attemptsOf(t, payoutId)).map((a) => a.outcome)).toEqual(["unknown"]);
  });

  it("polls one that is under review", async () => {
    const t = setup();
    const { payoutId } = await queuedRelease(t);
    await legacy(t, payoutId, { status: "pending_review", providerOrderId: "old" });
    mock("GET_STATUS", "pending");
    await t.action(internal.payouts.reconcile, { payoutId });
    expect((await payoutOf(t, payoutId)).status).toBe("pending_review");
    mock("GET_STATUS", "completed");
    await t.action(internal.payouts.reconcile, { payoutId });
    expect((await payoutOf(t, payoutId)).status).toBe("completed");
  });
});

describe("safety nets", () => {
  it("turns a dead worker's request into unknown, and requeues one it never sent", async () => {
    const t = setup();
    const { payoutId } = await queuedRelease(t);
    const stale = Date.now() - 20 * 60_000;
    await t.run((ctx) => ctx.db.patch(payoutId, { status: "sending", claimedAt: stale }));
    await t.mutation(internal.payouts.releaseStaleClaim, { payoutId });
    expect((await payoutOf(t, payoutId)).status).toBe("queued");

    await t.mutation(internal.payouts.claimNext, {});
    await t.mutation(internal.payouts.startAttempt, { payoutId });
    // A second start for the same request in flight is refused.
    expect(await t.mutation(internal.payouts.startAttempt, { payoutId })).toBeNull();
    await t.mutation(internal.payouts.releaseStaleClaim, { payoutId });
    expect((await payoutOf(t, payoutId)).status).toBe("sending"); // still fresh
    await t.run((ctx) => ctx.db.patch(payoutId, { claimedAt: stale }));
    await t.mutation(internal.payouts.releaseStaleClaim, { payoutId });
    expect((await payoutOf(t, payoutId)).status).toBe("unknown");
    expect((await attemptsOf(t, payoutId))[0].outcome).toBe("unknown");
  });

  it("never loses an answer that no attempt was waiting for", async () => {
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

  it("keeps the order id NabooPay gave when storing its answer fails", async () => {
    const t = setup();
    const { payoutId, structureId, causeId } = await queuedRelease(t);
    // Settling throws: two proof deadlines for one cause break the `unique()` of the completion.
    const extra = await t.run(async (ctx) => {
      const row = { causeId, structureId, reason: "release" as const, dueAt: 1, enforced: true };
      await ctx.db.insert("proofDeadlines", row);
      return await ctx.db.insert("proofDeadlines", row);
    });
    await drain(t);
    const [attempt] = await attemptsOf(t, payoutId);
    expect(attempt.outcome).toBe("unknown");
    expect(attempt.orderId).toMatch(/^mockpay_/);
    expect((await payoutOf(t, payoutId)).status).toBe("unknown");
    // Once the ledger is repaired, the order alone settles it.
    await t.run((ctx) => ctx.db.delete(extra));
    await t.action(internal.payouts.reconcile, { payoutId });
    expect(await payoutOf(t, payoutId)).toMatchObject({
      status: "completed",
      providerOrderId: attempt.orderId,
    });
  });
});

/** A failed release retried once: attempt 1 is dead, attempt 2 had `mode` as its answer. */
async function retriedRelease(t: T, mode: string) {
  const ids = await failedRelease(t);
  const { client } = await as(t, "moderator");
  await retry(client, ids.payoutId);
  mock("MODE", mode);
  await drain(t);
  mock("MODE", undefined);
  const [one, two] = await attemptsOf(t, ids.payoutId);
  return { ...ids, client, one, two };
}
const orders = (...entries: [string | undefined, string][]) =>
  mock("ORDERS", entries.map(([id, status]) => `${id}=${status}`).join(","));

describe("all attempts are judged together", () => {
  it("sends nothing when another check finds the first order paid after the worker's own", async () => {
    const t = setup();
    const { payoutId, donationId } = await failedRelease(t);
    const { client } = await as(t, "moderator");
    await retry(client, payoutId);
    await t.mutation(internal.payouts.claimNext, {});
    const [attempt] = await attemptsOf(t, payoutId);
    const check = { payoutId, readAt: Date.now() };
    const reading = { number: 1, orderId: attempt.orderId! };
    await t.mutation(internal.payouts.applyCheck, {
      ...check,
      verdict: "not_paid",
      readings: [{ ...reading, outcome: "failed" }],
      source: "worker",
    });
    expect((await payoutOf(t, payoutId)).status).toBe("sending");
    await t.mutation(internal.payouts.applyCheck, {
      ...check,
      verdict: "paid",
      readings: [{ ...reading, outcome: "completed" }],
      source: "moderator",
    });
    expect(await t.mutation(internal.payouts.startAttempt, { payoutId })).toBeNull();
    expect((await payoutOf(t, payoutId)).status).toBe("completed");
    expect(await attemptsOf(t, payoutId)).toHaveLength(1);
    expect(await t.run(async (ctx) => (await ctx.db.get(donationId))?.status)).toBe("released");
  });

  it.each([
    ["paid", "completed", "completed"],
    ["pending", "pending", "pending_review"],
    ["unknown", "unknown", "unknown"],
  ] as const)(
    "decides to send from the stored attempts: one is %s",
    async (_label, outcome, status) => {
      const t = setup();
      const { payoutId } = await failedRelease(t);
      const [attempt] = await attemptsOf(t, payoutId);
      await t.run(async (ctx) => {
        await ctx.db.patch(attempt._id, { outcome });
        await ctx.db.patch(payoutId, {
          status: "sending",
          claimedAt: Date.now(),
          lastCheckAt: Date.now() + 1,
          lastCheckVerdict: "not_paid",
        });
      });
      expect(await t.mutation(internal.payouts.startAttempt, { payoutId })).toBeNull();
      expect((await payoutOf(t, payoutId)).status).toBe(status);
      expect(await attemptsOf(t, payoutId)).toHaveLength(1);
    },
  );

  it("does not start a retry without a check made after the claim, or that is no longer owed", async () => {
    const t = setup();
    const { payoutId, donationId } = await failedRelease(t);
    const claim = (lastCheckAt: number) =>
      t.run((ctx) =>
        ctx.db.patch(payoutId, {
          status: "sending",
          claimedAt: 1000,
          lastCheckAt,
          lastCheckVerdict: "not_paid",
        }),
      );
    await claim(999);
    expect(await t.mutation(internal.payouts.startAttempt, { payoutId })).toBeNull();
    expect((await payoutOf(t, payoutId)).status).toBe("queued");
    await claim(1001);
    await t.run((ctx) => ctx.db.patch(donationId, { status: "refunded" }));
    expect(await t.mutation(internal.payouts.startAttempt, { payoutId })).toBeNull();
    expect((await payoutOf(t, payoutId)).status).toBe("failed");
  });

  it("never lets an older answer overwrite a newer one", async () => {
    const t = setup();
    const { payoutId } = await failedRelease(t);
    const [attempt] = await attemptsOf(t, payoutId);
    const apply = (outcome: "pending" | "failed", readAt: number) =>
      t.mutation(internal.payouts.applyCheck, {
        payoutId,
        verdict: outcome === "failed" ? "not_paid" : "pending",
        readings: [{ number: 1, outcome, orderId: attempt.orderId! }],
        readAt,
        source: "cron",
      });
    const now = Date.now();
    await apply("pending", now + 2000);
    await apply("failed", now + 1000); // asked before, answered after
    expect((await payoutOf(t, payoutId)).status).toBe("pending_review");
    await apply("failed", now + 3000);
    expect((await payoutOf(t, payoutId)).status).toBe("failed");
  });

  it("reports the second order still open when the first one pays, then its payment", async () => {
    const t = setup();
    const { payoutId, one, two } = await retriedRelease(t, "pending");
    orders([one.orderId, "completed"], [two.orderId, "pending"]);
    await t.action(internal.payouts.reconcile, { payoutId });
    expect(await payoutOf(t, payoutId)).toMatchObject({
      status: "completed",
      providerOrderId: one.orderId,
      following: true,
    });
    expect((await alerts(t)).at(-1)?.body).toContain("n'est pas terminé");
    expect(await actions(t)).toContain("payout.second_attempt_open");
    // The second one pays days later: found by the cron, reported once, ledger settled once.
    orders([one.orderId, "completed"], [two.orderId, "completed"]);
    await t.action(internal.payouts.reconcile, { payoutId });
    await t.action(internal.payouts.reconcile, { payoutId });
    const log = await actions(t);
    expect(log.filter((a) => a === "payout.duplicate")).toHaveLength(1);
    expect(log.filter((a) => a === "funds.release")).toHaveLength(1);
    expect((await alerts(t)).at(-1)?.body).toContain("payé deux fois");
  });

  it("follows a dead first order after the retry paid, for 30 days", async () => {
    const t = setup();
    const { payoutId, one, two } = await retriedRelease(t, "ok");
    expect(await payoutOf(t, payoutId)).toMatchObject({
      status: "completed",
      providerOrderId: two.orderId,
      following: true,
    });
    const open = () => t.query(internal.payouts.openPayouts, {});
    await t.run((ctx) => ctx.db.patch(payoutId, { lastCheckAt: Date.now() - 2 * 3600_000 }));
    expect(await open()).toEqual([payoutId]);
    orders([one.orderId, "pending"]); // the dead order comes back to life
    await t.action(internal.payouts.reconcile, { payoutId });
    await t.action(internal.payouts.reconcile, { payoutId });
    expect((await actions(t)).filter((a) => a === "payout.second_attempt_open")).toHaveLength(1);
    orders([one.orderId, "completed"]);
    await t.action(internal.payouts.reconcile, { payoutId });
    expect(await actions(t)).toContain("payout.duplicate");
    expect(await open()).toEqual([]); // looked at less than an hour ago
    await t.run((ctx) => ctx.db.patch(payoutId, { followUntil: Date.now() - 1 }));
    await t.action(internal.payouts.reconcile, { payoutId });
    expect((await payoutOf(t, payoutId)).following).toBeUndefined();
  });

  it("reports a payout listed late that nothing explains, once", async () => {
    const t = setup();
    await as(t, "moderator");
    const { payoutId } = await queuedRelease(t);
    mock("MODE", "timeout");
    await drain(t);
    mock("MODE", undefined);
    await age(t, payoutId);
    await t.action(internal.payouts.settleFromSupport, {
      payoutId,
      outcome: "not_paid",
      reference: "ticket 1",
      amount: NET,
      phoneEnding: "0001",
    });
    const { client } = await as(t, "moderator");
    await retry(client, payoutId);
    await drain(t);
    expect(await payoutOf(t, payoutId)).toMatchObject({ status: "completed", following: true });
    mock("RECONCILE_AMOUNT", "5000"); // the first request had paid after all
    await t.action(internal.payouts.reconcile, { payoutId });
    await t.action(internal.payouts.reconcile, { payoutId });
    expect((await actions(t)).filter((a) => a === "payout.duplicate")).toHaveLength(1);
  });

  it("alerts a last time when a second order is still open after 30 days", async () => {
    const t = setup();
    const { payoutId, one, two } = await retriedRelease(t, "pending");
    orders([one.orderId, "completed"], [two.orderId, "pending"]);
    const check = () => t.action(internal.payouts.reconcile, { payoutId });
    const reports = async () =>
      (await actions(t)).filter((a) => a === "payout.second_attempt_open").length;
    await check();
    await check();
    expect(await reports()).toBe(1);
    await t.run((ctx) => ctx.db.patch(payoutId, { followUntil: Date.now() - 1 }));
    await check();
    expect(await reports()).toBe(2);
    expect((await alerts(t)).at(-1)?.body).toContain("n'est pas terminé");
    expect((await payoutOf(t, payoutId)).following).toBeUndefined();
    await check(); // no longer followed
    expect(await reports()).toBe(2);
  });

  it("leaves a request in flight to the worker that sent it", async () => {
    const t = setup();
    const { payoutId } = await queuedRelease(t);
    await t.mutation(internal.payouts.claimNext, {});
    await t.mutation(internal.payouts.startAttempt, { payoutId });
    for (const outcome of ["failed", "completed"] as const) {
      await t.mutation(internal.payouts.applyCheck, {
        payoutId,
        verdict: outcome === "failed" ? "not_paid" : "paid",
        readings: [{ number: 1, outcome, orderId: "guess" }],
        readAt: Date.now(),
        source: "cron",
      });
    }
    const [attempt] = await attemptsOf(t, payoutId);
    expect(attempt.outcome).toBe("sending");
    expect(attempt.orderId).toBeUndefined();
    expect((await payoutOf(t, payoutId)).status).toBe("sending");
  });

  it("never gives an attempt an order that another payout owns", async () => {
    const t = setup();
    const other = await queuedRelease(t);
    await drain(t);
    const { providerOrderId } = await payoutOf(t, other.payoutId);
    const { payoutId, donationId } = await queuedRelease(t);
    mock("MODE", "timeout");
    await drain(t);
    // As if the other payout had recorded the order between this check's reading and its writing.
    await t.mutation(internal.payouts.applyCheck, {
      payoutId,
      verdict: "paid",
      readings: [{ number: 1, outcome: "completed", orderId: providerOrderId! }],
      readAt: Date.now() + 1,
      source: "cron",
    });
    expect((await attemptsOf(t, payoutId))[0]).toMatchObject({ outcome: "unknown" });
    expect((await payoutOf(t, payoutId)).status).toBe("unknown");
    expect(await t.run(async (ctx) => (await ctx.db.get(donationId))?.status)).toBe("held");
  });

  it("does not follow a payout paid at the first send", async () => {
    const t = setup();
    const { payoutId } = await queuedRelease(t);
    await drain(t);
    expect((await payoutOf(t, payoutId)).following).toBeUndefined();
  });

  it("settles with the first order when it pays while the second request is on its way", async () => {
    const t = setup();
    const { payoutId, donationId } = await failedRelease(t);
    const { client } = await as(t, "moderator");
    await retry(client, payoutId);
    await t.mutation(internal.payouts.claimNext, {});
    await t.run((ctx) =>
      ctx.db.patch(payoutId, { lastCheckVerdict: "not_paid", lastCheckAt: Date.now() + 1 }),
    );
    expect(await t.mutation(internal.payouts.startAttempt, { payoutId })).not.toBeNull();
    const [one] = await attemptsOf(t, payoutId);
    await t.mutation(internal.payouts.applyCheck, {
      payoutId,
      verdict: "paid",
      readings: [{ number: 1, outcome: "completed", orderId: one.orderId! }],
      readAt: Date.now(),
      source: "moderator",
    });
    // The request in flight keeps the row, so that no other payout starts.
    expect((await payoutOf(t, payoutId)).status).toBe("sending");
    expect(await t.run(async (ctx) => (await ctx.db.get(donationId))?.status)).toBe("held");
    await t.mutation(internal.payouts.payoutCompleted, {
      payoutId,
      providerOrderId: "second",
      reviewPending: false,
    });
    expect(await payoutOf(t, payoutId)).toMatchObject({
      status: "completed",
      providerOrderId: one.orderId,
    });
    const log = await actions(t);
    expect(log.filter((a) => a === "payout.duplicate")).toHaveLength(1);
    expect(log.filter((a) => a === "funds.release")).toHaveLength(1);
  });

  it.each([
    ["a partial list", { LIST_MODE: "partial" }],
    ["an unexplained payout", { RECONCILE_AMOUNT: "5000" }],
    ["an unreadable list", { LIST_MODE: "error" }],
  ])("fails a rejected review with an alert despite %s", async (_label, env) => {
    const t = setup();
    const { client } = await as(t, "moderator");
    const { payoutId } = await queuedRelease(t);
    mock("MODE", "pending");
    await drain(t);
    await age(t, payoutId);
    mock("GET_STATUS", "failed");
    for (const [k, value] of Object.entries(env)) mock(k, value);
    await t.action(internal.payouts.reconcile, { payoutId });
    expect((await payoutOf(t, payoutId)).status).toBe("failed");
    expect((await alerts(t)).at(-1)?.body).toContain("NabooPay le signale comme échoué");
    if (!("LIST_MODE" in env) || env.LIST_MODE === "partial") {
      expect((await itemOf(client, payoutId))?.retryBlocker).toBe("not_confirmed");
    }
    mock("LIST_MODE", undefined);
    mock("RECONCILE_AMOUNT", undefined);
    await client.action(api.payoutReview.recheck, { payoutId });
    expect((await itemOf(client, payoutId))?.retryBlocker).toBeNull();
  });

  it.each([
    ["missing", "unproven", "résultat inconnu"],
    ["error", "unreadable", "ne répond pas"],
  ])("alerts once when an order stays %s", async (status, verdict, text) => {
    const t = setup();
    await as(t, "moderator");
    const { payoutId } = await queuedRelease(t);
    mock("MODE", "pending");
    await drain(t);
    const before = (await alerts(t)).length;
    mock("GET_STATUS", status);
    const check = () => t.action(internal.payouts.reconcile, { payoutId });
    await check();
    expect(await payoutOf(t, payoutId)).toMatchObject({
      status: "pending_review",
      lastCheckVerdict: verdict,
    });
    expect(await alerts(t)).toHaveLength(before);
    await age(t, payoutId, 11 * 60_000);
    await t.run(async (ctx) => {
      const row = (await ctx.db.get(payoutId))!;
      if (row.unreadableSince) {
        await ctx.db.patch(payoutId, { unreadableSince: row.unreadableSince - 11 * 60_000 });
      }
    });
    await check();
    await check();
    const sent = await alerts(t);
    expect(sent).toHaveLength(before + 1);
    expect(sent.at(-1)?.body).toContain(text);
  });

  it("alerts about a queued retry NabooPay keeps not answering for, and spaces the tries", async () => {
    const t = setup();
    const { payoutId } = await failedRelease(t);
    const { client } = await as(t, "moderator");
    await retry(client, payoutId);
    const before = (await alerts(t)).length;
    mock("GET_STATUS", "error");
    await drain(t);
    const row = await payoutOf(t, payoutId);
    expect(row.status).toBe("queued");
    expect(row.notBefore).toBeGreaterThan(Date.now());
    await t.run((ctx) =>
      ctx.db.patch(payoutId, {
        notBefore: 0,
        unreadableSince: row.unreadableSince! - 11 * 60_000,
      }),
    );
    await drain(t);
    expect(await alerts(t)).toHaveLength(before + 1);
    expect(await attemptsOf(t, payoutId)).toHaveLength(1);
  });

  it("settles a payout found paid even when the balance is short", async () => {
    const t = setup();
    const { payoutId } = await failedRelease(t);
    const { client } = await as(t, "moderator");
    await retry(client, payoutId);
    mock("GET_STATUS", "completed");
    mock("BALANCE", "1");
    await drain(t);
    expect((await payoutOf(t, payoutId)).status).toBe("completed");
  });
});

describe("the cron checks", () => {
  it("frees the queue when a dead worker's payout cannot be settled, and says so once", async () => {
    vi.useFakeTimers();
    try {
      const t = setup();
      const { payoutId, causeId, structureId, donationId } = await failedRelease(t);
      const { client } = await as(t, "moderator");
      await retry(client, payoutId);
      await t.mutation(internal.payouts.claimNext, {});
      await t.run((ctx) =>
        ctx.db.patch(payoutId, { lastCheckVerdict: "not_paid", lastCheckAt: Date.now() + 1 }),
      );
      expect(await t.mutation(internal.payouts.startAttempt, { payoutId })).not.toBeNull();
      // The first order pays while the second request is on its way, then the worker dies...
      const [one] = await attemptsOf(t, payoutId);
      await t.mutation(internal.payouts.applyCheck, {
        payoutId,
        verdict: "paid",
        readings: [{ number: 1, outcome: "completed", orderId: one.orderId! }],
        readAt: Date.now(),
        source: "moderator",
      });
      // ...and the ledger cannot be settled.
      const extra = await t.run(async (ctx) => {
        const row = { causeId, structureId, reason: "release" as const, dueAt: 1, enforced: true };
        await ctx.db.insert("proofDeadlines", row);
        await ctx.db.patch(payoutId, { claimedAt: Date.now() - 20 * 60_000 });
        return await ctx.db.insert("proofDeadlines", row);
      });
      const behind = await queuedRelease(t);
      const before = (await alerts(t)).length;
      mock("ORDERS", `${one.orderId}=completed`);
      const cron = async () => {
        await t.action(internal.payouts.checkOpenPayouts, {});
        await t.finishAllScheduledFunctions(vi.runAllTimers);
      };
      await cron();
      vi.setSystemTime(Date.now() + 11 * 60_000); // long enough for the "nobody can conclude" alert
      await cron();
      expect(await payoutOf(t, payoutId)).toMatchObject({
        status: "unknown",
        providerOrderId: one.orderId,
      });
      expect(await t.run(async (ctx) => (await ctx.db.get(donationId))?.status)).toBe("held");
      const sent = (await alerts(t)).slice(before);
      expect(sent).toHaveLength(1);
      expect(sent[0].body).toContain("n'a pas pu être enregistré");
      // The payout behind it goes out, and this one is not sent again.
      await drain(t);
      expect((await payoutOf(t, behind.payoutId)).status).toBe("completed");
      expect(await attemptsOf(t, payoutId)).toHaveLength(2);
      // Once the ledger is repaired, the next check settles it, once.
      await t.run((ctx) => ctx.db.delete(extra));
      await cron();
      expect((await payoutOf(t, payoutId)).status).toBe("completed");
      expect(await t.run(async (ctx) => (await ctx.db.get(donationId))?.status)).toBe("released");
    } finally {
      vi.useRealTimers();
    }
  });

  /** A row whose worker died 20 minutes ago. */
  const claimLongAgo = (t: T, id: Id<"payouts">) =>
    t.run((ctx) => ctx.db.patch(id, { status: "sending", claimedAt: Date.now() - 20 * 60_000 }));

  it("returns to the queue a claim that sent nothing, even when releasing it failed", async () => {
    const t = setup();
    await as(t, "moderator");
    const { payoutId } = await queuedRelease(t);
    await claimLongAgo(t, payoutId);
    await t.mutation(internal.payouts.parkStaleClaim, { payoutId });
    expect((await payoutOf(t, payoutId)).status).toBe("queued");
    expect(await attemptsOf(t, payoutId)).toEqual([]);
    expect(await alerts(t)).toEqual([]);
    // It is then sent normally, once.
    await drain(t);
    expect((await payoutOf(t, payoutId)).status).toBe("completed");
    expect(await attemptsOf(t, payoutId)).toHaveLength(1);
  });

  it("parks a claim whose request may have gone out, and never sends it again", async () => {
    const t = setup();
    await as(t, "moderator");
    const { payoutId } = await queuedRelease(t);
    await t.mutation(internal.payouts.claimNext, {});
    await t.mutation(internal.payouts.startAttempt, { payoutId });
    await claimLongAgo(t, payoutId);
    await t.mutation(internal.payouts.parkStaleClaim, { payoutId });
    await drain(t);
    expect((await payoutOf(t, payoutId)).status).toBe("unknown");
    const attempts = await attemptsOf(t, payoutId);
    expect(attempts.map((a) => a.outcome)).toEqual(["unknown"]);
    expect(await alerts(t)).toHaveLength(1);
  });

  it("parks a paid payout whose ledger cannot be settled, even if this claim sent nothing", async () => {
    const t = setup();
    await as(t, "moderator");
    const { payoutId, causeId, structureId } = await failedRelease(t);
    // The only order finally paid, but two proof deadlines for one release stop it from being settled.
    await t.run(async (ctx) => {
      const [one] = await ctx.db
        .query("payoutAttempts")
        .filter((q) => q.eq(q.field("payoutId"), payoutId))
        .collect();
      await ctx.db.patch(one._id, { outcome: "completed" });
      const row = { causeId, structureId, reason: "release" as const, dueAt: 1, enforced: true };
      await ctx.db.insert("proofDeadlines", row);
      await ctx.db.insert("proofDeadlines", row);
    });
    await claimLongAgo(t, payoutId);
    const before = (await alerts(t)).length;
    await t.mutation(internal.payouts.parkStaleClaim, { payoutId });
    const [one] = await attemptsOf(t, payoutId);
    expect(await payoutOf(t, payoutId)).toMatchObject({
      status: "unknown",
      providerOrderId: one.orderId,
    });
    expect(await alerts(t)).toHaveLength(before + 1);
    await drain(t);
    expect((await payoutOf(t, payoutId)).status).toBe("unknown");
    expect(await attemptsOf(t, payoutId)).toHaveLength(1);
  });

  it("parks an old row without a claim date: nobody knows whether it was sent", async () => {
    const t = setup();
    await as(t, "moderator");
    const { payoutId } = await queuedRelease(t);
    await t.run((ctx) =>
      ctx.db.patch(payoutId, {
        status: "sending",
        claimedAt: undefined,
        createdAt: Date.now() - 20 * 60_000,
      }),
    );
    await t.mutation(internal.payouts.parkStaleClaim, { payoutId });
    expect((await payoutOf(t, payoutId)).status).toBe("unknown");
    expect(await alerts(t)).toHaveLength(1);
    await drain(t);
    expect((await payoutOf(t, payoutId)).status).toBe("unknown");
    expect((await attemptsOf(t, payoutId)).map((a) => a.outcome)).toEqual(["unknown"]);
  });

  it("does not park a claim that is still fresh", async () => {
    const t = setup();
    const { payoutId } = await queuedRelease(t);
    await t.mutation(internal.payouts.claimNext, {});
    await t.mutation(internal.payouts.startAttempt, { payoutId });
    await t.mutation(internal.payouts.parkStaleClaim, { payoutId });
    expect((await payoutOf(t, payoutId)).status).toBe("sending");
    expect((await attemptsOf(t, payoutId))[0].outcome).toBe("sending");
  });

  it("alerts once per outage when the balance cannot be read, and sends nothing", async () => {
    vi.useFakeTimers();
    try {
      const t = setup();
      await as(t, "moderator");
      const { payoutId } = await queuedRelease(t);
      const later = (minutes: number) => vi.setSystemTime(Date.now() + minutes * 60_000);
      const about = async () =>
        (await alerts(t)).filter((n) => n.body.includes("est illisible")).length;
      mock("BALANCE", "error");
      await drain(t);
      later(5);
      await drain(t);
      expect(await about()).toBe(0);
      later(6);
      await drain(t);
      later(60);
      await drain(t);
      expect(await about()).toBe(1);
      expect((await payoutOf(t, payoutId)).status).toBe("queued");
      expect(await attemptsOf(t, payoutId)).toEqual([]);

      mock("BALANCE", undefined);
      await drain(t);
      expect((await payoutOf(t, payoutId)).status).toBe("completed");

      // Another outage is reported again, even when only the daily check sees it.
      mock("BALANCE", "error");
      later(60);
      expect(await t.action(internal.payouts.dailyLedgerCheck, {})).toMatchObject({
        balance: null,
      });
      expect(await about()).toBe(1);
      later(24 * 60);
      await t.action(internal.payouts.dailyLedgerCheck, {});
      expect(await about()).toBe(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("reminds the moderators once of a review that drags on", async () => {
    const t = setup();
    await as(t, "moderator");
    const { payoutId } = await queuedRelease(t);
    mock("MODE", "pending");
    await drain(t);
    mock("GET_STATUS", "pending");
    const check = () => t.action(internal.payouts.reconcile, { payoutId });
    const before = (await alerts(t)).length;
    await age(t, payoutId, 3 * DAY_MS - 60_000);
    await check();
    expect(await alerts(t)).toHaveLength(before);
    await age(t, payoutId, 2 * 60_000);
    await check();
    await check();
    const sent = (await alerts(t)).slice(before);
    expect(sent).toHaveLength(1);
    expect(sent[0].body).toContain("depuis plus de 3 jours");
  });

  const unknownRow = (t: T, i: number, lastCheckAt?: number) =>
    t.run((ctx) =>
      ctx.db.insert("payouts", {
        kind: "release",
        targetId: `t${i}`,
        amount: NET,
        method: "wave",
        phone: PHONE,
        name: "Awa Diop",
        status: "unknown",
        attempts: 0,
        createdAt: i,
        lastCheckAt,
      }),
    );

  it("takes the payouts checked longest ago first, so none is starved", async () => {
    const t = setup();
    for (let i = 0; i < 40; i++) await unknownRow(t, i, 1000 + i);
    const never = await unknownRow(t, 99);
    const ids = await t.query(internal.payouts.openPayouts, {});
    expect(ids).toHaveLength(35);
    expect(ids[0]).toBe(never);
  });

  it("goes on with the others when one cannot be settled", async () => {
    vi.useFakeTimers();
    try {
      const t = setup();
      mock("MODE", "pending");
      const broken = await queuedRelease(t);
      await drain(t);
      const good = await queuedRelease(t);
      await drain(t);
      await t.run(async (ctx) => {
        const { causeId, structureId } = broken;
        const row = { causeId, structureId, reason: "release" as const, dueAt: 1, enforced: true };
        await ctx.db.insert("proofDeadlines", row);
        await ctx.db.insert("proofDeadlines", row);
      });
      mock("GET_STATUS", "completed");
      const { scheduled } = await t.action(internal.payouts.checkOpenPayouts, {});
      expect(scheduled).toBe(2);
      await t.finishAllScheduledFunctions(vi.runAllTimers);
      expect((await payoutOf(t, good.payoutId)).status).toBe("completed");
      const row = await payoutOf(t, broken.payoutId);
      expect(row.status).toBe("pending_review");
      expect(row.unreadableSince).toBeDefined(); // the moderators are told if it lasts
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("the moderators' screen", () => {
  const newAccount = {
    method: "orange_money" as const,
    accountNumber: "+221780000099",
    holderName: "Fatou Fall",
    phoneVerifiedAt: 1,
  };

  it("shows the number each send used, apart from the one a retry would use", async () => {
    const t = setup();
    const { payoutId, structureId } = await failedRelease(t);
    const { client } = await as(t, "moderator");
    await t.run((ctx) =>
      ctx.db.patch(structureId, { payout: { ...newAccount, verifiedAt: Date.now() } }),
    );
    const item = (await itemOf(client, payoutId))!;
    expect(item).toMatchObject({ method: "wave", phone: "+221 77 ••• 00 01" });
    expect(item.attempts[0]).toMatchObject({ method: "wave", phone: "+221 77 ••• 00 01" });
    expect(item.target).toMatchObject({
      method: "orange_money",
      phone: "+221 78 ••• 00 99",
      recipient: "Fatou Fall",
      changed: true,
    });
    expect(JSON.stringify(item)).not.toMatch(/\+221\d/);
  });

  it("refuses a retry whose recipient changed since it was displayed", async () => {
    const t = setup();
    const { payoutId, structureId } = await failedRelease(t);
    const { client } = await as(t, "moderator");
    const { version } = (await itemOf(client, payoutId))!.target;
    // Same masked number and method, approved again: only the approval date differs.
    await t.run((ctx) =>
      ctx.db.patch(structureId, {
        payout: {
          method: "wave",
          accountNumber: "+221779990001",
          holderName: "Awa Diop",
          phoneVerifiedAt: 1,
          verifiedAt: Date.now() + 1,
        },
      }),
    );
    await expectAppError(
      client.action(api.payoutReview.retry, { payoutId, reason: REASON, target: version }),
      "CONFLICT",
      /a changé depuis l'affichage/,
    );
    expect((await payoutOf(t, payoutId)).status).toBe("failed");
  });

  it("writes to the moderators in French", async () => {
    const t = setup();
    await as(t, "moderator");
    await failedRelease(t, "fail");
    const [alert] = await alerts(t);
    expect(alert.body).toContain("demande refusée par NabooPay");
    expect(alert.body).not.toContain("invalid");
  });

  it("keeps a paid payout reported as a possible double payment findable", async () => {
    const t = setup();
    const { payoutId, client, one, two } = await retriedRelease(t, "ok");
    expect((await client.query(api.payoutReview.list)).duplicates).toEqual([]);
    orders([one.orderId, "completed"]);
    await t.action(internal.payouts.reconcile, { payoutId });
    const { toReview, duplicates } = await client.query(api.payoutReview.list);
    expect(toReview).toEqual([]);
    expect(duplicates).toHaveLength(1);
    expect(duplicates[0]).toMatchObject({ id: payoutId, status: "completed", strayOrderId: null });
    expect(duplicates[0].attempts.map((a) => a.orderId)).toEqual([one.orderId, two.orderId]);
    expect(JSON.stringify(duplicates)).not.toContain("770000001");
  });

  it("lists a paid payout while its second order is open, and no longer once that one is dead", async () => {
    const t = setup();
    const { payoutId, structureId, client, one, two } = await retriedRelease(t, "pending");
    orders([one.orderId, "completed"], [two.orderId, "pending"]);
    await t.action(internal.payouts.reconcile, { payoutId });
    // The account changes meanwhile: a settled payout must not announce another send.
    await t.run((ctx) =>
      ctx.db.patch(structureId, { payout: { ...newAccount, verifiedAt: Date.now() } }),
    );
    const listed = async () => (await client.query(api.payoutReview.list)).duplicates;
    expect(await listed()).toHaveLength(1);
    expect((await listed())[0]).toMatchObject({ status: "completed", target: { changed: false } });

    orders([one.orderId, "completed"], [two.orderId, "failed"]);
    await t.action(internal.payouts.reconcile, { payoutId });
    expect(await listed()).toEqual([]);
    expect(await actions(t)).toContain("payout.duplicate_cleared");

    // The dead order comes back to life and pays: listed again.
    orders([one.orderId, "completed"], [two.orderId, "completed"]);
    await t.action(internal.payouts.reconcile, { payoutId });
    await t.action(internal.payouts.reconcile, { payoutId });
    expect(await listed()).toHaveLength(1);
  });

  it("keeps listing a payout whose second order is on none of its attempts", async () => {
    const t = setup();
    const { payoutId, client } = await retriedRelease(t, "ok");
    await t.mutation(internal.payouts.payoutCompleted, {
      payoutId,
      providerOrderId: "late-order",
      reviewPending: false,
    });
    await t.action(internal.payouts.reconcile, { payoutId });
    const { duplicates } = await client.query(api.payoutReview.list);
    expect(duplicates).toHaveLength(1);
    expect(duplicates[0].strayOrderId).toBe("late-order");
  });

  it("says when more payouts exist than it shows", async () => {
    const t = setup();
    const { payoutId } = await failedRelease(t);
    const { client } = await as(t, "moderator");
    expect((await client.query(api.payoutReview.list)).truncated).toBe(false);
    await t.run(async (ctx) => {
      const { _id, _creationTime, ...row } = (await ctx.db.get(payoutId))!;
      void _id;
      void _creationTime;
      for (let i = 0; i < 50; i++) await ctx.db.insert("payouts", row);
    });
    const list = await client.query(api.payoutReview.list);
    expect(list.toReview).toHaveLength(50);
    expect(list.truncated).toBe(true);
    expect(await client.query(api.payoutReview.count)).toBe(51);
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

  type Answer = {
    outcome: "paid" | "not_paid";
    orderId?: string;
    amount?: number;
    phoneEnding?: string;
    unreadableOrder?: boolean;
  };
  const settle = (t: T, payoutId: Id<"payouts">, answer: Answer) =>
    t.action(internal.payouts.settleFromSupport, {
      payoutId,
      reference: "ticket 1",
      amount: NET,
      phoneEnding: "0001",
      ...answer,
    });
  const released = (t: T, id: Id<"donations">) =>
    t.run(async (ctx) => (await ctx.db.get(id))?.status);

  it("not paid: allows a retry, with every check still applied", async () => {
    const t = setup();
    const { payoutId } = await unknownRelease(t);
    expect(await settle(t, payoutId, { outcome: "not_paid" })).toEqual({ status: "failed" });
    const { client } = await as(t, "moderator");
    mock("RECONCILE_AMOUNT", "5000"); // NabooPay lists a paid twin after all
    expect((await retry(client, payoutId)).retried).toBe(false);
    // The screen says so instead of offering a retry that would be refused again.
    expect((await itemOf(client, payoutId))?.retryBlocker).toBe("not_confirmed");
    await expectAppError(retry(client, payoutId), "CONFLICT", /dernière vérification/);
    mock("RECONCILE_AMOUNT", undefined);
    await client.action(api.payoutReview.recheck, { payoutId });
    expect((await retry(client, payoutId)).retried).toBe(true);
    await drain(t);
    expect((await payoutOf(t, payoutId)).status).toBe("completed");
  });

  it("not paid: works for an order NabooPay cannot show, unless it shows it alive", async () => {
    const t = setup();
    const { client } = await as(t, "moderator");
    const { payoutId } = await queuedRelease(t);
    mock("MODE", "pending");
    await drain(t);
    mock("MODE", undefined);
    await age(t, payoutId);
    mock("GET_STATUS", "pending");
    await expect(settle(t, payoutId, { outcome: "not_paid" })).rejects.toThrow("as pending");
    mock("GET_STATUS", "error");
    await expect(settle(t, payoutId, { outcome: "not_paid" })).rejects.toThrow("cannot be read");
    mock("GET_STATUS", "missing");
    expect(await settle(t, payoutId, { outcome: "not_paid" })).toEqual({ status: "failed" });
    // Still unreadable: support's answer is enough for a retry to go through.
    expect((await retry(client, payoutId)).retried).toBe(true);
    await drain(t);
    expect((await attemptsOf(t, payoutId)).map((a) => a.outcome)).toEqual([
      "not_paid",
      "completed",
    ]);
  });

  it.each(["completed", "pending"])(
    "not paid: is overridden by an order NabooPay reports %s later",
    async (status) => {
      const t = setup();
      const { client } = await as(t, "moderator");
      const { payoutId } = await queuedRelease(t);
      mock("MODE", "pending");
      await drain(t);
      mock("MODE", undefined);
      await age(t, payoutId);
      mock("GET_STATUS", "missing");
      await settle(t, payoutId, { outcome: "not_paid" });
      mock("GET_STATUS", status);
      expect((await retry(client, payoutId)).retried).toBe(false);
      await drain(t);
      expect(await attemptsOf(t, payoutId)).toHaveLength(1);
      expect((await payoutOf(t, payoutId)).status).toBe(
        status === "pending" ? "pending_review" : "completed",
      );
    },
  );

  it("paid: settles the ledger without sending, and keeps the full answer", async () => {
    const t = setup();
    const { payoutId, donationId } = await unknownRelease(t);
    await expect(settle(t, payoutId, { outcome: "paid" })).rejects.toThrow("orderId is required");
    orders(["np-1", `completed:${NET}:${PHONE}`]);
    await settle(t, payoutId, { outcome: "paid", orderId: " np-1 " });
    expect((await payoutOf(t, payoutId)).status).toBe("completed");
    expect(await attemptsOf(t, payoutId)).toHaveLength(1);
    expect(await released(t, donationId)).toBe("released");
    const log = await t.run((ctx) => ctx.db.query("auditLog").collect());
    expect(log.find((r) => r.action === "payout.support_answer")?.details).toMatchObject({
      outcome: "paid",
      reference: "ticket 1",
      orderId: "np-1",
      orderVerified: true,
      amount: NET,
      phoneEnding: "0001",
      attempts: [1],
      statusBefore: "unknown",
    });
    await expect(settle(t, payoutId, { outcome: "paid", orderId: "np-1" })).rejects.toThrow(
      "only unknown, failed or pending_review",
    );
  });

  it.each<[string, Answer, string]>([
    ["another amount", { outcome: "not_paid", amount: 4999 }, "amount does not match"],
    ["another number", { outcome: "not_paid", phoneEnding: "9999" }, "no attempt"],
    ["too few digits", { outcome: "not_paid", phoneEnding: "1" }, "at least 4 digits"],
    ["an unknown order", { outcome: "paid", orderId: "typo" }, "cannot be read (404)"],
    ["an order that did not pay", { outcome: "paid", orderId: "dead" }, "as failed"],
    ["an order of another amount", { outcome: "paid", orderId: "small" }, "another amount"],
    ["an order to another number", { outcome: "paid", orderId: "else" }, "another number"],
  ])("refuses %s", async (_label, answer, message) => {
    const t = setup();
    const { payoutId, donationId } = await unknownRelease(t);
    orders(
      ["typo", "missing"],
      ["dead", "failed"],
      ["small", `completed:10:${PHONE}`],
      ["else", `completed:${NET}:+221770009999`],
    );
    await expect(settle(t, payoutId, answer)).rejects.toThrow(message);
    expect((await payoutOf(t, payoutId)).status).toBe("unknown");
    expect(await released(t, donationId)).toBe("held");
    expect(await actions(t)).not.toContain("payout.support_answer");
  });

  it("refuses an order that belongs to another payout", async () => {
    const t = setup();
    const other = await queuedRelease(t);
    await drain(t);
    const { providerOrderId } = await payoutOf(t, other.payoutId);
    const { payoutId, donationId } = await unknownRelease(t);
    orders([providerOrderId, `completed:${NET}:${PHONE}`]);
    await expect(
      settle(t, payoutId, { outcome: "paid", orderId: providerOrderId }),
    ).rejects.toThrow("already belongs to another payout");
    expect(await released(t, donationId)).toBe("held");
  });

  it("refuses an order this payout sent to another number", async () => {
    const t = setup();
    const { payoutId, structureId, donationId } = await failedRelease(t);
    const [first] = await attemptsOf(t, payoutId);
    await t.run((ctx) =>
      ctx.db.patch(structureId, {
        payout: {
          method: "orange_money",
          accountNumber: "+221780000099",
          holderName: "Fatou Fall",
          phoneVerifiedAt: 1,
          verifiedAt: Date.now(),
        },
      }),
    );
    const { client } = await as(t, "moderator");
    await retry(client, payoutId);
    mock("MODE", "timeout");
    await drain(t);
    mock("MODE", undefined);
    await age(t, payoutId);
    orders([first.orderId, "missing"]);
    await expect(
      settle(t, payoutId, {
        outcome: "paid",
        orderId: first.orderId,
        phoneEnding: "0099",
        unreadableOrder: true,
      }),
    ).rejects.toThrow("was sent to another number");
    expect(await released(t, donationId)).toBe("held");
    expect((await payoutOf(t, payoutId)).status).toBe("unknown");
  });

  it("paid: never replaces an attempt's own order; a payment made elsewhere is one more line", async () => {
    const t = setup();
    const { payoutId } = await failedRelease(t);
    const [first] = await attemptsOf(t, payoutId);
    orders(["manual", `completed:${NET}:${PHONE}`]);
    await settle(t, payoutId, { outcome: "paid", orderId: "manual" });
    const attempts = await attemptsOf(t, payoutId);
    expect(attempts.map((a) => [a.outcome, a.orderId])).toEqual([
      ["failed", first.orderId],
      ["completed", "manual"],
    ]);
    expect((await payoutOf(t, payoutId)).providerOrderId).toBe("manual");
  });
});
