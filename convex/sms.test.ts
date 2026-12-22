/// <reference types="vite/client" />
// SMS delivery through a real provider, with `fetch` mocked: code sending failures and pacing.
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { fr } from "../lib/strings.fr";
import { api, internal } from "./_generated/api";
import { scheduleSms, SMS_PRIORITY } from "./notify";
import schema from "./schema";

const modules = import.meta.glob("./**/*.ts");
const PHONE = "+221771234567";
const T0 = new Date("2026-12-22T10:00:00Z").getTime();

let status: number | "network";
let messages: string[];
let errors: string[];
/** Runs while the provider handles a send. */
let onSend: () => unknown;
let run = 0;

beforeEach(() => {
  vi.useFakeTimers({ now: T0, toFake: ["Date"] });
  status = 201;
  messages = [];
  errors = [];
  onSend = () => {};
  run += 1; // new credentials, so no token is shared between tests
  vi.stubEnv("OTP_HASH_SECRET", "test-secret");
  vi.stubEnv("SMS_PROVIDER", "orange");
  vi.stubEnv("ORANGE_SMS_CLIENT_ID", `id-${run}`);
  vi.stubEnv("ORANGE_SMS_CLIENT_SECRET", "secret");
  vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
    errors.push(args.map(String).join(" "));
  });
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    if (url.includes("/oauth/")) {
      return new Response(JSON.stringify({ access_token: "tok", expires_in: "3600" }));
    }
    const { outboundSMSMessageRequest: request } = JSON.parse(String(init.body));
    messages.push(request.outboundSMSTextMessage.message);
    await onSend();
    if (status === "network") throw new Error("reset");
    return new Response("{}", { status });
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const setup = () => convexTest(schema, modules);
type T = ReturnType<typeof setup>;
type Purpose = "donor_signup" | "password_reset" | "org_contact";

const send = (t: T, purpose: Purpose = "donor_signup", phone = PHONE) =>
  t.action(api.otp.send, { purpose, phone });
const unavailable = { data: { code: "RATE_LIMITED", message: fr.errors.smsUnavailable } };
const codeIn = (message: string) => /\d{6}/.exec(message)![0];
const verify = (t: T, code: string, purpose: Purpose = "donor_signup", phone = PHONE) =>
  t.mutation(internal.otp.verify, { purpose, phone, code });
const settle = (t: T) => t.finishAllScheduledFunctions(() => {});
const capCount = (t: T) =>
  t.run(async (ctx) => (await ctx.db.query("rateLimits").collect())[0]?.count);

describe("otp.send when the provider fails", () => {
  it("answers in French, voids the code and lets the user try again at once", async () => {
    const t = setup();
    status = 403;
    await expect(send(t)).rejects.toMatchObject(unavailable);
    expect(await capCount(t)).toBe(0);
    expect(await verify(t, codeIn(messages[0]))).toEqual({ ok: false, reason: "invalid" });
    expect(errors.join()).not.toContain(codeIn(messages[0]));
    expect(errors.join()).not.toContain("771234567");

    status = 201;
    await send(t);
    expect(await capCount(t)).toBe(1);
    expect(await verify(t, codeIn(messages[1]))).toMatchObject({ ok: true });
  });

  it("still limits tries to 3 per 10 minutes, without using up the day", async () => {
    const t = setup();
    status = 403;
    for (let round = 0; round < 4; round += 1) {
      for (let i = 0; i < 3; i += 1) {
        await expect(send(t)).rejects.toMatchObject(unavailable);
        vi.setSystemTime(Date.now() + 1);
      }
      await expect(send(t)).rejects.toMatchObject({
        data: { message: fr.errors.otpRateLimited },
      });
      vi.setSystemTime(Date.now() + 11 * 60_000);
    }
    status = 201;
    await send(t);
  });

  it("keeps the previous code usable when a resend fails", async () => {
    const t = setup();
    await send(t);
    vi.setSystemTime(Date.now() + 61_000);
    status = 403;
    await expect(send(t)).rejects.toMatchObject(unavailable);
    expect(await verify(t, codeIn(messages[0]))).toMatchObject({ ok: true });
  });

  it("opens the code step when the SMS may still arrive, and keeps the wait", async () => {
    const t = setup();
    for (const [answer, phone] of [
      ["network", PHONE],
      [504, "+221770000001"],
    ] as const) {
      status = answer;
      messages = [];
      expect(await send(t, "donor_signup", phone)).toMatchObject({ channel: "sms" });
      expect(messages).toHaveLength(1);
      expect(await verify(t, codeIn(messages[0]), "donor_signup", phone)).toMatchObject({
        ok: true,
      });
      await expect(send(t, "donor_signup", phone)).rejects.toMatchObject({
        data: { message: fr.errors.otpCooldown(60) },
      });
    }
  });

  it("answers in French when the credentials are missing, without using a send", async () => {
    const t = setup();
    vi.stubEnv("ORANGE_SMS_CLIENT_SECRET", "");
    await expect(send(t)).rejects.toMatchObject(unavailable);
    expect(await t.run((ctx) => ctx.db.query("otpCodes").collect())).toHaveLength(0);
  });
});

describe("password reset", () => {
  const UNKNOWN = "+221770000000";
  const reset = (t: T, phone = PHONE) => send(t, "password_reset", phone);
  async function withDonor() {
    const t = setup();
    await t.run((ctx) =>
      ctx.db.insert("users", {
        role: "donor",
        name: "Awa",
        phone: PHONE,
        disabled: false,
        createdAt: T0,
      }),
    );
    return t;
  }

  it("answers before the provider does, and schedules no code", async () => {
    const t = await withDonor();
    let release = () => {};
    onSend = () => new Promise<void>((resolve) => (release = resolve));
    await reset(t); // would hang if it waited for the send
    const jobs = await t.run((ctx) => ctx.db.system.query("_scheduled_functions").collect());
    expect(jobs.map((job) => Object.keys(job.args[0] as object).sort())).toEqual([
      ["otpId", "phone"],
    ]);
    await vi.waitFor(() => expect(messages).toHaveLength(1));
    release();
    await settle(t);
    expect(await verify(t, codeIn(messages[0]), "password_reset")).toMatchObject({ ok: true });
  });

  it("keeps the earlier code usable when a resend fails", async () => {
    const t = await withDonor();
    await reset(t);
    await settle(t);
    vi.setSystemTime(Date.now() + 61_000);
    status = 403;
    await reset(t);
    await settle(t);
    expect(messages).toHaveLength(2);
    expect(await verify(t, codeIn(messages[1]), "password_reset")).toMatchObject({ ok: false });
    expect(await verify(t, codeIn(messages[0]), "password_reset")).toMatchObject({ ok: true });
  });

  it("behaves the same for known and unknown numbers when the provider fails", async () => {
    const t = await withDonor();
    status = 403;
    const seen: Record<string, unknown[]> = { [PHONE]: [], [UNKNOWN]: [] };
    for (const phone of [PHONE, UNKNOWN]) {
      const record = async (step: Promise<unknown>) =>
        seen[phone].push(
          await step.then(
            (value) => (value as { ok?: boolean }).ok ?? "answered",
            (e: { data: { message: string } }) => e.data.message,
          ),
        );
      for (let i = 0; i < 4; i += 1) {
        await record(reset(t, phone));
        await settle(t);
        await record(reset(t, phone)); // within 60 s
        vi.setSystemTime(Date.now() + 61_000);
      }
      for (let i = 0; i < 6; i += 1) {
        const check = await verify(t, "000000", "password_reset", phone);
        seen[phone].push(check.ok ? "ok" : check.reason);
      }
    }
    expect(seen[PHONE]).toEqual(seen[UNKNOWN]);
    expect(seen[PHONE].at(-1)).toBe("locked");
    expect(messages).toHaveLength(3);
    expect(errors.join()).not.toContain("771234567");
  });

  it("does not reveal the account once the daily cap is reached", async () => {
    const t = await withDonor();
    vi.stubEnv("SMS_DAILY_CAP", "1");
    await send(t, "donor_signup", "+221770000001");
    messages = [];
    const known = await reset(t);
    const unknown = await reset(t, UNKNOWN);
    await settle(t);
    expect(Object.keys(known)).toEqual(Object.keys(unknown));
    expect(messages).toEqual([]);
    expect(errors.join()).toContain("daily cap reached");
    expect(await capCount(t)).toBe(1);
  });
});

describe("notification SMS", () => {
  const batch = (n: number, text = "message") =>
    Array.from({ length: n }, (_, i) => ({ to: PHONE, text: `${text} ${i}` }));
  const waiting = (t: T) => t.run((ctx) => ctx.db.query("smsQueue").collect());
  const jobs = (t: T) => t.run((ctx) => ctx.db.system.query("_scheduled_functions").collect());
  const newAlert = (t: T) =>
    t.run(async (ctx) => {
      const hospitalId = await ctx.db.insert("structures", {
        name: "Hôpital",
        type: "Hôpital (don de sang)",
        region: "Dakar",
        commune: "Pikine",
        status: "approved",
        onboardingPhase: 1,
        contactName: "Dr Sarr",
        phone: "+221770000009",
        email: "hopital@test.sn",
        receiptFileId: await ctx.storage.store(new Blob(["%PDF"])),
        createdAt: T0,
      });
      const createdBy = await ctx.db.insert("users", {
        role: "hospital",
        name: "Dr Sarr",
        disabled: false,
        createdAt: T0,
      });
      return ctx.db.insert("bloodAlerts", {
        hospitalId,
        bloodTypes: [],
        level: "normale",
        unitsNeeded: 1,
        unitsCollected: 0,
        targetCommunes: ["Pikine"],
        estimatedRecipients: 3,
        channels: { inApp: true, sms: true },
        closed: false,
        createdBy,
        createdAt: T0,
      });
    });

  it("sends through one worker, at most 4 per second", async () => {
    const t = setup();
    const times: number[] = [];
    onSend = () => times.push(performance.now());
    await t.run((ctx) => scheduleSms(ctx, batch(2, "a")));
    await t.run((ctx) => scheduleSms(ctx, batch(2, "b")));
    expect(await jobs(t)).toHaveLength(1);
    await settle(t);
    expect(messages).toEqual(["a 0", "a 1", "b 0", "b 1"]);
    for (let i = 1; i < times.length; i += 1) {
      expect(times[i] - times[i - 1]).toBeGreaterThan(200);
    }
    // The queue is empty and the worker is gone: the next message starts another one.
    await t.run((ctx) => scheduleSms(ctx, batch(1, "c")));
    await settle(t);
    expect(messages.at(-1)).toBe("c 0");
  });

  it("lets notifications and vital alerts pass a large fan-out", async () => {
    const t = setup();
    const alertId = await newAlert(t);
    await t.run(async (ctx) => {
      await scheduleSms(ctx, batch(2, "normale"), { priority: SMS_PRIORITY.normale, alertId });
      await scheduleSms(ctx, batch(1, "vitale"), { priority: SMS_PRIORITY.vitale, alertId });
      await scheduleSms(ctx, batch(1, "remboursement"));
    });
    await settle(t);
    expect(messages).toEqual(["remboursement 0", "vitale 0", "normale 0", "normale 1"]);
  });

  it.each(["closed", "expired"])("stops calling donors once the alert is %s", async (end) => {
    const t = setup();
    const alertId = await newAlert(t);
    await t.run((ctx) => scheduleSms(ctx, batch(4, "appel"), { priority: 3, alertId }));
    onSend = () =>
      t.run((ctx) =>
        ctx.db.patch(alertId, end === "closed" ? { closed: true } : { deadlineAt: T0 }),
      );
    vi.spyOn(console, "log").mockImplementation(() => {});
    await settle(t);
    expect(messages).toEqual(["appel 0"]);
    expect(await waiting(t)).toEqual([]);
  });

  it("goes on after one failure, and masks the number in the log", async () => {
    const t = setup();
    status = 400;
    await t.run((ctx) => scheduleSms(ctx, batch(3)));
    await settle(t);
    expect(messages).toHaveLength(3);
    expect(errors).toHaveLength(3);
    expect(errors.join()).not.toContain("771234567");
  });

  it("hands over to a new run before the action limit, without losing messages", async () => {
    const t = setup();
    onSend = () => vi.setSystemTime(Date.now() + 4 * 60_000);
    await t.run((ctx) => scheduleSms(ctx, batch(3)));
    await settle(t);
    expect(messages).toEqual(["message 0", "message 1", "message 2"]);
    expect((await jobs(t)).length).toBeGreaterThan(2);
  });

  it("keeps the queue when the credentials are refused, and resumes later", async () => {
    const t = setup();
    status = 401;
    await t.run((ctx) => scheduleSms(ctx, batch(3)));
    await settle(t);
    expect(messages).toHaveLength(1);
    expect(await waiting(t)).toHaveLength(3);

    status = 201;
    messages = [];
    await t.mutation(internal.notify.resumeSms, {});
    await settle(t);
    expect(messages).toHaveLength(3);
  });

  it("restarts after a crashed run, and drops notifications over an hour late", async () => {
    const t = setup();
    await t.run(async (ctx) => {
      const jobId = await ctx.scheduler.runAfter(60_000, internal.notify.drainSms, {});
      await ctx.scheduler.cancel(jobId);
      await ctx.db.insert("smsWorker", { jobId });
      const old = { to: PHONE, text: "old", priority: 0, queuedAt: T0 - 61 * 60_000 };
      await ctx.db.insert("smsQueue", old);
      await scheduleSms(ctx, batch(1, "new"));
    });
    await settle(t);
    expect(messages).toEqual(["new 0"]);
    expect(errors.join()).toContain("over 1 h late");
  });
});
