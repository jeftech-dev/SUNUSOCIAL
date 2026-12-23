/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { DAY_MS } from "../lib/config";
import { fr } from "../lib/strings.fr";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import schema from "./schema";

const modules = import.meta.glob("./**/*.ts");
const setup = () => convexTest(schema, modules);
type T = ReturnType<typeof setup>;

let logs: string[] = [];
function lastSmsCode(phone: string): string {
  const line = [...logs].reverse().find((l) => l.startsWith(`[SMS console] to ${phone}:`));
  const code = line?.match(/code est (\d{6})/)?.[1];
  if (!code) throw new Error(`no SMS code sent to ${phone}`);
  return code;
}

beforeEach(() => {
  logs = [];
  vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => {
    logs.push(args.map(String).join(" "));
  });
});
afterEach(() => vi.restoreAllMocks());

function errorData(error: unknown): { code?: string } {
  const data = (error as { data?: unknown }).data;
  return typeof data === "string" ? JSON.parse(data) : ((data as object) ?? {});
}
async function expectAppError(promise: Promise<unknown>, code: string) {
  const error = await promise.then(
    () => null,
    (e: unknown) => e,
  );
  expect(error, `expected ${code}`).not.toBeNull();
  expect(errorData(error).code).toBe(code);
}

async function storeFile(t: T): Promise<Id<"_storage">> {
  return t.run((ctx) =>
    ctx.storage.store(new Blob([new Uint8Array(16)], { type: "application/pdf" })),
  );
}

async function structureCtx(t: T) {
  const receiptFileId = await storeFile(t);
  const structureId = await t.run((ctx) =>
    ctx.db.insert("structures", {
      name: "Foyer Jàmm",
      type: "Foyer",
      region: "Dakar",
      commune: "Rufisque",
      contactName: "Awa Diop",
      phone: "+221770000001",
      email: "jamm@example.sn",
      receiptFileId,
      payout: {
        method: "wave" as const,
        accountNumber: "+221770000001",
        holderName: "Awa Diop",
        phoneVerifiedAt: Date.now(),
        verifiedAt: Date.now(),
      },
      status: "approved" as const,
      onboardingPhase: 1 as const,
      createdAt: Date.now(),
    }),
  );
  const responsibleId = await t.run((ctx) =>
    ctx.db.insert("users", {
      name: "Awa Diop",
      role: "structure",
      structureId,
      phone: "+221770000001",
      disabled: false,
      createdAt: Date.now(),
    }),
  );
  const sessionId = await t.run((ctx) =>
    ctx.db.insert("authSessions", {
      userId: responsibleId,
      expirationTime: Date.now() + DAY_MS,
      mfaVerifiedAt: Date.now(),
    }),
  );
  return {
    structureId,
    responsibleId,
    client: t.withIdentity({ subject: `${responsibleId}|${sessionId}` }),
  };
}

async function moderatorClient(t: T) {
  const userId = await t.run((ctx) =>
    ctx.db.insert("users", {
      name: "Mod",
      role: "moderator",
      disabled: false,
      createdAt: Date.now(),
    }),
  );
  const sessionId = await t.run((ctx) =>
    ctx.db.insert("authSessions", {
      userId,
      expirationTime: Date.now() + DAY_MS,
      mfaVerifiedAt: Date.now(),
    }),
  );
  return t.withIdentity({ subject: `${userId}|${sessionId}` });
}

async function activeCause(
  t: T,
  structureId: Id<"structures">,
  deadline = Date.now() + 5 * DAY_MS,
) {
  const bannerFileId = await storeFile(t);
  return t.run((ctx) =>
    ctx.db.insert("causes", {
      structureId,
      title: "Cantine scolaire",
      description: "d",
      category: "Alimentation",
      bannerFileId,
      endType: "date",
      goalAmount: 1_000_000,
      deadline,
      extensionCount: 0,
      urgency: "normal",
      raised: 0,
      donorCount: 0,
      status: "active",
      submittedAt: Date.now(),
      approvedAt: Date.now(),
    }),
  );
}

const getCause = (t: T, id: Id<"causes">) => t.run((ctx) => ctx.db.get(id));
const getStructure = (t: T, id: Id<"structures">) => t.run((ctx) => ctx.db.get(id));

// ---------------------------------------------------------------------------
// Extensions
// ---------------------------------------------------------------------------

describe("extensions.request + decideExtension", () => {
  it("requests and approves a cause-deadline extension, notifying donors", async () => {
    const t = setup();
    const s = await structureCtx(t);
    const mod = await moderatorClient(t);
    const deadline = Date.now() + 5 * DAY_MS;
    const causeId = await activeCause(t, s.structureId, deadline);
    const until = deadline + 10 * DAY_MS;

    const { requestId } = await s.client.mutation(api.extensions.request, {
      kind: "cause_deadline",
      targetId: causeId,
      requestedUntil: until,
      reason: "Collecte plus lente que prévu.",
    });
    const res = await mod.mutation(api.moderation.decideExtension, {
      requestId,
      decision: "approve",
    });
    expect(res.newDate).toBe(until);
    const cause = await getCause(t, causeId);
    expect(cause?.deadline).toBe(until);
    expect(cause?.extensionCount).toBe(1);
    await t.finishAllScheduledFunctions(() => {});
  });

  it("rejects a date beyond the max extension and a non-owner", async () => {
    const t = setup();
    const s = await structureCtx(t);
    const deadline = Date.now() + 5 * DAY_MS;
    const causeId = await activeCause(t, s.structureId, deadline);
    await expectAppError(
      s.client.mutation(api.extensions.request, {
        kind: "cause_deadline",
        targetId: causeId,
        requestedUntil: deadline + 40 * DAY_MS, // > MAX_EXTENSION_DAYS (30)
        reason: "trop",
      }),
      "VALIDATION",
    );
    const other = await structureCtx(t);
    await expectAppError(
      other.client.mutation(api.extensions.request, {
        kind: "cause_deadline",
        targetId: causeId,
        requestedUntil: deadline + 5 * DAY_MS,
        reason: "pas à moi",
      }),
      "FORBIDDEN",
    );
  });

  it("refuses an extension with a reason", async () => {
    const t = setup();
    const s = await structureCtx(t);
    const mod = await moderatorClient(t);
    const deadline = Date.now() + 5 * DAY_MS;
    const causeId = await activeCause(t, s.structureId, deadline);
    const { requestId } = await s.client.mutation(api.extensions.request, {
      kind: "cause_deadline",
      targetId: causeId,
      requestedUntil: deadline + 5 * DAY_MS,
      reason: "x",
    });
    await expectAppError(
      mod.mutation(api.moderation.decideExtension, { requestId, decision: "refuse" }),
      "VALIDATION",
    );
    await mod.mutation(api.moderation.decideExtension, {
      requestId,
      decision: "refuse",
      reason: "Pas de justification suffisante.",
    });
    expect(await t.run((ctx) => ctx.db.get(requestId))).toMatchObject({ status: "refused" });
    expect((await getCause(t, causeId))?.deadline).toBe(deadline); // unchanged
  });

  it("rejects a second pending request for the same target", async () => {
    const t = setup();
    const s = await structureCtx(t);
    const deadline = Date.now() + 5 * DAY_MS;
    const causeId = await activeCause(t, s.structureId, deadline);
    await s.client.mutation(api.extensions.request, {
      kind: "cause_deadline",
      targetId: causeId,
      requestedUntil: deadline + 5 * DAY_MS,
      reason: "première",
    });
    await expectAppError(
      s.client.mutation(api.extensions.request, {
        kind: "cause_deadline",
        targetId: causeId,
        requestedUntil: deadline + 8 * DAY_MS,
        reason: "deuxième",
      }),
      "CONFLICT",
    );
  });

  it("refuses to approve a stale request that would move the deadline backwards", async () => {
    const t = setup();
    const s = await structureCtx(t);
    const mod = await moderatorClient(t);
    const deadline = Date.now() + 5 * DAY_MS;
    const causeId = await activeCause(t, s.structureId, deadline);
    // A request for +5 days, left pending.
    const { requestId } = await s.client.mutation(api.extensions.request, {
      kind: "cause_deadline",
      targetId: causeId,
      requestedUntil: deadline + 5 * DAY_MS,
      reason: "x",
    });
    // Meanwhile the deadline is pushed further out (e.g. by another extension).
    await t.run((ctx) => ctx.db.patch(causeId, { deadline: deadline + 20 * DAY_MS }));
    // Approving the stale request must not pull the deadline back to deadline+5.
    await expectAppError(
      mod.mutation(api.moderation.decideExtension, { requestId, decision: "approve" }),
      "CONFLICT",
    );
    expect((await getCause(t, causeId))?.deadline).toBe(deadline + 20 * DAY_MS);
  });

  it("refuses to approve an extension for a cause that is no longer active", async () => {
    const t = setup();
    const s = await structureCtx(t);
    const mod = await moderatorClient(t);
    const deadline = Date.now() + 5 * DAY_MS;
    const causeId = await activeCause(t, s.structureId, deadline);
    const { requestId } = await s.client.mutation(api.extensions.request, {
      kind: "cause_deadline",
      targetId: causeId,
      requestedUntil: deadline + 5 * DAY_MS,
      reason: "x",
    });
    await t.run((ctx) => ctx.db.patch(causeId, { status: "closed" }));
    await expectAppError(
      mod.mutation(api.moderation.decideExtension, { requestId, decision: "approve" }),
      "CONFLICT",
    );
  });

  it("extends a proof deadline", async () => {
    const t = setup();
    const s = await structureCtx(t);
    const mod = await moderatorClient(t);
    const causeId = await activeCause(t, s.structureId);
    const dueAt = Date.now() + 3 * DAY_MS;
    const deadlineId = await t.run((ctx) =>
      ctx.db.insert("proofDeadlines", {
        causeId,
        structureId: s.structureId,
        reason: "release",
        dueAt,
        enforced: true,
      }),
    );
    const until = dueAt + 7 * DAY_MS;
    const { requestId } = await s.client.mutation(api.extensions.request, {
      kind: "proof_deadline",
      targetId: deadlineId,
      requestedUntil: until,
      reason: "Besoin de plus de temps pour le dossier.",
    });
    await mod.mutation(api.moderation.decideExtension, { requestId, decision: "approve" });
    expect((await t.run((ctx) => ctx.db.get(deadlineId)))?.dueAt).toBe(until);
  });
});

// ---------------------------------------------------------------------------
// Payout-account change
// ---------------------------------------------------------------------------

const NEW_NUMBER = "+221760000003";

describe("structures.requestPayoutChange + decidePayoutAccount", () => {
  it("requests a change with an SMS code and blocks payouts until approved", async () => {
    const t = setup();
    const s = await structureCtx(t);
    const mod = await moderatorClient(t);
    await t.action(api.otp.send, { purpose: "payout_number", phone: NEW_NUMBER });

    await s.client.mutation(api.structures.requestPayoutChange, {
      payout: {
        method: "orange_money",
        accountNumber: NEW_NUMBER,
        holderName: "Awa Diop",
      },
      otpCode: lastSmsCode(NEW_NUMBER),
    });
    let structure = await getStructure(t, s.structureId);
    expect(structure?.payoutPending?.accountNumber).toBe(NEW_NUMBER);
    expect(structure?.payoutPending?.verifiedAt).toBeUndefined();

    // While a change is pending, a release is blocked (DT-24).
    const causeId = await activeCause(t, s.structureId);
    await t.run((ctx) =>
      ctx.db.insert("donations", {
        causeId,
        donorId: s.responsibleId,
        amount: 5100,
        fee: 100,
        platformFee: 0,
        net: 5000,
        method: "wave",
        provider: "mock",
        providerTxnId: "txn_block",
        status: "held",
        createdAt: Date.now(),
      }),
    );
    const release = await t.mutation(internal.payments.releaseCause, { causeId });
    expect(release.released).toBe(false);
    expect(await t.run((ctx) => ctx.db.query("payouts").collect())).toHaveLength(0);

    // Approve: pending moves to live, verified.
    await mod.mutation(api.moderation.decidePayoutAccount, {
      structureId: s.structureId,
      decision: "approve",
    });
    structure = await getStructure(t, s.structureId);
    expect(structure?.payoutPending).toBeUndefined();
    expect(structure?.payout?.accountNumber).toBe(NEW_NUMBER);
    expect(structure?.payout?.verifiedAt).toBeDefined();
  });

  it("rejects a second change while one is still pending", async () => {
    const t = setup();
    const s = await structureCtx(t);
    await t.action(api.otp.send, { purpose: "payout_number", phone: NEW_NUMBER });
    await s.client.mutation(api.structures.requestPayoutChange, {
      payout: {
        method: "orange_money",
        accountNumber: NEW_NUMBER,
        holderName: "Awa Diop",
      },
      otpCode: lastSmsCode(NEW_NUMBER),
    });
    const SECOND = "+221760000004";
    await t.action(api.otp.send, { purpose: "payout_number", phone: SECOND });
    await expectAppError(
      s.client.mutation(api.structures.requestPayoutChange, {
        payout: {
          method: "wave",
          accountNumber: SECOND,
          holderName: "Awa Diop",
        },
        otpCode: lastSmsCode(SECOND),
      }),
      "CONFLICT",
    );
    // The first pending account is untouched.
    expect((await getStructure(t, s.structureId))?.payoutPending?.accountNumber).toBe(NEW_NUMBER);
  });

  it("counts wrong SMS codes and locks the code after 5", async () => {
    const t = setup();
    const s = await structureCtx(t);
    await t.action(api.otp.send, { purpose: "payout_number", phone: NEW_NUMBER });
    const code = lastSmsCode(NEW_NUMBER);
    const attempt = (otpCode: string) =>
      s.client.mutation(api.structures.requestPayoutChange, {
        payout: { method: "wave", accountNumber: NEW_NUMBER, holderName: "Awa Diop" },
        otpCode,
      });
    const wrong = code === "000000" ? "111111" : "000000";
    for (let i = 0; i < 4; i++) {
      expect(await attempt(wrong)).toEqual({
        ok: false,
        error: { code: "OTP_INVALID", message: fr.errors.otpInvalid },
      });
    }
    const locked = { ok: false, error: { code: "OTP_INVALID", message: fr.errors.otpLocked } };
    expect(await attempt(wrong)).toEqual(locked);
    expect(await attempt(wrong)).toEqual(locked);
    // Even the right code is refused once locked, and nothing was recorded.
    expect(await attempt(code)).toEqual(locked);
    expect((await getStructure(t, s.structureId))?.payoutPending).toBeUndefined();
  });

  it("fails for a form opened before the code moved out of `payout`, instead of a false success", async () => {
    const t = setup();
    const s = await structureCtx(t);
    const payout = {
      method: "wave" as const,
      accountNumber: NEW_NUMBER,
      holderName: "Awa Diop",
      otpCode: "000000",
    };
    await expect(
      s.client.mutation(api.structures.requestPayoutChange, { payout } as never),
    ).rejects.toThrow();
  });

  it("refuses a change and keeps the old account", async () => {
    const t = setup();
    const s = await structureCtx(t);
    const mod = await moderatorClient(t);
    await t.action(api.otp.send, { purpose: "payout_number", phone: NEW_NUMBER });
    await s.client.mutation(api.structures.requestPayoutChange, {
      payout: {
        method: "orange_money",
        accountNumber: NEW_NUMBER,
        holderName: "Awa Diop",
      },
      otpCode: lastSmsCode(NEW_NUMBER),
    });
    await mod.mutation(api.moderation.decidePayoutAccount, {
      structureId: s.structureId,
      decision: "refuse",
      reason: "Le nom ne correspond pas.",
    });
    const structure = await getStructure(t, s.structureId);
    expect(structure?.payoutPending).toBeUndefined();
    expect(structure?.payout?.accountNumber).toBe("+221770000001"); // unchanged
  });
});

// ---------------------------------------------------------------------------
// Queues
// ---------------------------------------------------------------------------

describe("moderation.queues (extensions + payout changes)", () => {
  it("lists pending extension and payout-change requests", async () => {
    const t = setup();
    const s = await structureCtx(t);
    const mod = await moderatorClient(t);
    const deadline = Date.now() + 5 * DAY_MS;
    const causeId = await activeCause(t, s.structureId, deadline);
    await s.client.mutation(api.extensions.request, {
      kind: "cause_deadline",
      targetId: causeId,
      requestedUntil: deadline + 5 * DAY_MS,
      reason: "x",
    });
    await t.action(api.otp.send, { purpose: "payout_number", phone: NEW_NUMBER });
    await s.client.mutation(api.structures.requestPayoutChange, {
      payout: {
        method: "orange_money",
        accountNumber: NEW_NUMBER,
        holderName: "Awa Diop",
      },
      otpCode: lastSmsCode(NEW_NUMBER),
    });

    const queues = await mod.query(api.moderation.queues, {});
    expect(queues.extensions.count).toBe(1);
    expect(queues.extensions.items[0]).toMatchObject({
      kind: "cause_deadline",
      target: "Cantine scolaire",
    });
    expect(queues.payoutChanges.count).toBe(1);
    expect(queues.payoutChanges.items[0].accountNumber).toContain("0003");
  });

  it("lists a pending payout change even when the structure is not approved", async () => {
    const t = setup();
    const s = await structureCtx(t);
    const mod = await moderatorClient(t);
    // Payouts are blocked whenever a change is pending, so a non-approved structure's change must
    // still reach a moderator or it would strand that structure's payouts forever.
    await t.run((ctx) => ctx.db.patch(s.structureId, { status: "pending" }));
    await t.action(api.otp.send, { purpose: "payout_number", phone: NEW_NUMBER });
    await s.client.mutation(api.structures.requestPayoutChange, {
      payout: {
        method: "orange_money",
        accountNumber: NEW_NUMBER,
        holderName: "Awa Diop",
      },
      otpCode: lastSmsCode(NEW_NUMBER),
    });
    const queues = await mod.query(api.moderation.queues, {});
    expect(queues.payoutChanges.count).toBe(1);
  });
});

describe("structures.myPayout", () => {
  it("shows the active account and the pending change with masked numbers", async () => {
    const t = setup();
    const s = await structureCtx(t);
    expect(await s.client.query(api.structures.myPayout, {})).toEqual({
      active: { method: "wave", maskedNumber: "+221 77 ••• 00 01", holderName: "Awa Diop" },
      pending: null,
    });

    await t.action(api.otp.send, { purpose: "payout_number", phone: NEW_NUMBER });
    await s.client.mutation(api.structures.requestPayoutChange, {
      payout: {
        method: "orange_money",
        accountNumber: NEW_NUMBER,
        holderName: "Awa Diop",
      },
      otpCode: lastSmsCode(NEW_NUMBER),
    });
    const view = await s.client.query(api.structures.myPayout, {});
    expect(view?.pending).toEqual({
      method: "orange_money",
      maskedNumber: "+221 76 ••• 00 03",
      holderName: "Awa Diop",
    });
    expect(view?.active?.maskedNumber).toBe("+221 77 ••• 00 01");
    // The raw number never leaves the server.
    expect(JSON.stringify(view)).not.toContain(NEW_NUMBER);
  });

  it("is for structures only", async () => {
    const t = setup();
    const mod = await moderatorClient(t);
    await expectAppError(mod.query(api.structures.myPayout, {}), "FORBIDDEN");
  });
});

describe("causes.estimateNet", () => {
  it("returns the goal itself, which already counts net amounts", async () => {
    const t = setup();
    const s = await structureCtx(t);
    expect(await s.client.query(api.causes.estimateNet, { goalAmount: 100_000 })).toBe(100_000);
  });

  it("is null for an amount that cannot be a goal", async () => {
    const t = setup();
    const s = await structureCtx(t);
    expect(await s.client.query(api.causes.estimateNet, { goalAmount: 0 })).toBeNull();
    expect(await s.client.query(api.causes.estimateNet, { goalAmount: 12.5 })).toBeNull();
  });

  it("is for structures only", async () => {
    const t = setup();
    const mod = await moderatorClient(t);
    await expectAppError(mod.query(api.causes.estimateNet, { goalAmount: 1000 }), "FORBIDDEN");
  });
});
