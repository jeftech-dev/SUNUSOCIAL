/// <reference types="vite/client" />
// SMS delivery through a real provider, with `fetch` mocked: code sending failures and pacing.
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { fr } from "../lib/strings.fr";
import { api, internal } from "./_generated/api";
import { scheduleSms } from "./notify";
import schema from "./schema";

const modules = import.meta.glob("./**/*.ts");
const PHONE = "+221771234567";
const T0 = new Date("2026-12-22T10:00:00Z").getTime();

let status: number | "network";
let messages: string[];
let errors: string[];
let run = 0;

beforeEach(() => {
  vi.useFakeTimers({ now: T0, toFake: ["Date"] });
  status = 201;
  messages = [];
  errors = [];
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
const verify = (t: T, code: string) =>
  t.mutation(internal.otp.verify, { purpose: "donor_signup", phone: PHONE, code });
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

  it("keeps the code and the wait when the SMS may still arrive", async () => {
    const t = setup();
    status = "network";
    await expect(send(t)).rejects.toMatchObject(unavailable);
    expect(await verify(t, codeIn(messages[0]))).toMatchObject({ ok: true });
    await expect(send(t)).rejects.toMatchObject({ data: { message: fr.errors.otpCooldown(60) } });
  });

  it("does not reveal an account through a failed password reset", async () => {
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
    status = 403;
    const known = await send(t, "password_reset");
    const unknown = await send(t, "password_reset", "+221770000000");
    expect(messages).toHaveLength(1);
    expect(Object.keys(known)).toEqual(Object.keys(unknown));
    // Asking again answers the same for both too.
    for (const phone of [PHONE, "+221770000000"]) {
      await expect(send(t, "password_reset", phone)).rejects.toMatchObject({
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

describe("notification SMS", () => {
  const batch = (n: number) =>
    Array.from({ length: n }, (_, i) => ({ to: PHONE, text: `message ${i}` }));

  it("reserves consecutive slots at 4 per second across mutations", async () => {
    const t = setup();
    const delays = () =>
      t.run(async (ctx) =>
        (await ctx.db.system.query("_scheduled_functions").collect()).map(
          (job) => job.scheduledTime - T0,
        ),
      );
    // Far enough in the future for nothing to run during the test.
    await t.run((ctx) =>
      ctx.db.insert("rateLimits", { key: "sms:queue", windowStart: T0 + 60_000, count: 0 }),
    );
    await t.run((ctx) => scheduleSms(ctx, batch(60)));
    await t.run((ctx) => scheduleSms(ctx, batch(1)));
    expect(await delays()).toEqual([60_000, 66_250, 72_500, 75_000]);
  });

  it("goes on after one failure, and masks the number in the log", async () => {
    const t = setup();
    status = 400;
    vi.useFakeTimers({ now: T0, toFake: ["Date", "setTimeout", "clearTimeout"] });
    const done = t.action(internal.notify.sendSmsBatch, { messages: batch(3) });
    await vi.advanceTimersByTimeAsync(5_000);
    await done;
    expect(messages).toHaveLength(3);
    expect(errors).toHaveLength(3);
    expect(errors.join()).not.toContain("771234567");
  });

  it("stops when the credentials are refused", async () => {
    const t = setup();
    status = 401;
    await t.action(internal.notify.sendSmsBatch, { messages: batch(3) });
    expect(messages).toHaveLength(1);
    expect(errors.at(-1)).toContain("2 message(s) not sent");
  });
});
