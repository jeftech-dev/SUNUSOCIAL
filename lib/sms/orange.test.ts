import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { getSmsProvider, smsIntervalMs } from "./index";
import { createOrangeProvider, ORANGE_SEND_URL, ORANGE_TOKEN_URL } from "./orange";
import { SmsProviderError } from "./types";

const TO = "+221771234567";
const TEXT = "SUNUSOCIAL\u00a0: votre code est 583014.";

type Reply = Response | Error | "hang";
const reply = (status: number, body?: unknown) =>
  new Response(body === undefined ? null : JSON.stringify(body), { status });
const tokenReply = (value = "tok-1", expiresIn: unknown = "3600") =>
  reply(200, { token_type: "Bearer", access_token: value, expires_in: expiresIn });
const sent = () => reply(201, {});

function setup(replies: Reply[], senderName?: string) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const waits: number[] = [];
  const provider = createOrangeProvider({
    clientId: "client-id",
    clientSecret: "client-secret",
    senderName,
    sleep: async (ms) => void waits.push(ms),
    fetch: (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      const next = replies.shift();
      if (next === undefined) throw new Error("unexpected request");
      if (next === "hang") {
        return new Promise((_resolve, reject) => {
          init.signal!.addEventListener("abort", () => reject(new Error("aborted")));
        });
      }
      if (next instanceof Error) throw next;
      return next;
    }) as unknown as typeof fetch,
  });
  const urls = () => calls.map((c) => (c.url === ORANGE_TOKEN_URL ? "token" : "send"));
  return { provider, calls, waits, urls };
}

async function failureOf(promise: Promise<void>): Promise<SmsProviderError> {
  const error = await promise.then(
    () => null,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(SmsProviderError);
  const text = `${String(error)} ${(error as Error).stack} ${JSON.stringify(error)}`;
  for (const secret of ["client-secret", "tok-", "583014", "771234567", btoa("client-id")]) {
    expect(text).not.toContain(secret);
  }
  return error as SmsProviderError;
}

describe("Orange SMS provider", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it("gets a token and sends the documented request", async () => {
    const { provider, calls } = setup([tokenReply(), sent()], "SUNUSOCIAL");
    await provider.send(TO, TEXT);
    expect(calls[0].url).toBe("https://api.orange.com/oauth/v3/token");
    expect(calls[0].init.body).toBe("grant_type=client_credentials");
    expect(calls[0].init.headers).toMatchObject({
      Authorization: `Basic ${btoa("client-id:client-secret")}`,
      "Content-Type": "application/x-www-form-urlencoded",
    });
    expect(calls[1].url).toBe(
      "https://api.orange.com/smsmessaging/v1/outbound/tel%3A%2B2210000/requests",
    );
    expect(calls[1].url).toBe(ORANGE_SEND_URL);
    expect(calls[1].init.headers).toMatchObject({ Authorization: "Bearer tok-1" });
    expect(JSON.parse(String(calls[1].init.body))).toEqual({
      outboundSMSMessageRequest: {
        address: "tel:+221771234567",
        senderAddress: "tel:+2210000",
        senderName: "SUNUSOCIAL",
        outboundSMSTextMessage: { message: "SUNUSOCIAL : votre code est 583014." },
      },
    });
  });

  it("leaves senderName out until one is set", async () => {
    const { provider, calls } = setup([tokenReply(), sent()], " ");
    await provider.send(TO, TEXT);
    expect(String(calls[1].init.body)).not.toContain("senderName");
  });

  it("reuses the token until a minute before it expires", async () => {
    const { provider, urls } = setup([tokenReply(), sent(), sent(), tokenReply("tok-2"), sent()]);
    await provider.send(TO, TEXT);
    vi.setSystemTime(Date.now() + 3_539_000);
    await provider.send(TO, TEXT);
    vi.setSystemTime(Date.now() + 1_000);
    await provider.send(TO, TEXT);
    expect(urls()).toEqual(["token", "send", "send", "token", "send"]);
  });

  it("does not keep a token without a usable lifetime", async () => {
    const { provider, urls } = setup([
      tokenReply("tok-1", "soon"),
      sent(),
      tokenReply("tok-2"),
      sent(),
    ]);
    await provider.send(TO, TEXT);
    await provider.send(TO, TEXT);
    expect(urls()).toEqual(["token", "send", "token", "send"]);
  });

  it("refetches an expired token once", async () => {
    const { provider, calls } = setup([
      tokenReply(),
      reply(401, { code: 42, message: "Expired credentials" }),
      tokenReply("tok-2"),
      sent(),
    ]);
    await provider.send(TO, TEXT);
    expect(calls[3].init.headers).toMatchObject({ Authorization: "Bearer tok-2" });
  });

  it("gives up when the new token is refused too", async () => {
    const expired = () => reply(401, { code: 42 });
    const { provider, urls } = setup([tokenReply(), expired(), tokenReply("tok-2"), expired()]);
    const error = await failureOf(provider.send(TO, TEXT));
    expect(error).toMatchObject({ kind: "auth", maybeSent: false });
    expect(urls()).toEqual(["token", "send", "token", "send"]);
  });

  it.each([
    [400, { requestError: { serviceException: { messageId: "SVC0002", text: TO } } }, "rejected"],
    [401, { code: 41 }, "auth"],
    [403, { requestError: { policyException: { messageId: "POL0001" } } }, "forbidden"],
  ])("does not retry a %i", async (status, body, kind) => {
    const { provider, waits, urls } = setup([tokenReply(), reply(status, body)]);
    const error = await failureOf(provider.send(TO, TEXT));
    expect(error).toMatchObject({ kind, maybeSent: false });
    expect(error.message).toContain(String(status));
    expect(waits).toEqual([]);
    expect(urls()).toEqual(["token", "send"]);
  });

  it.each([429, 503])("retries a send answered %i with growing waits", async (status) => {
    const { provider, waits } = setup([tokenReply(), reply(status), reply(status), sent()]);
    await provider.send(TO, TEXT);
    expect(waits).toEqual([1_000, 3_000]);
  });

  it.each([429, 503, 504])("retries a token request answered %i", async (status) => {
    const { provider, waits, urls } = setup([reply(status), reply(status), tokenReply(), sent()]);
    await provider.send(TO, TEXT);
    expect(waits).toEqual([1_000, 3_000]);
    expect(urls()).toEqual(["token", "token", "token", "send"]);
  });

  it("stops after one send answered 504, which may have gone out", async () => {
    const { provider, waits, urls } = setup([tokenReply(), reply(504)]);
    expect(await failureOf(provider.send(TO, TEXT))).toMatchObject({
      kind: "unavailable",
      maybeSent: true,
    });
    expect(waits).toEqual([]);
    expect(urls()).toEqual(["token", "send"]);
  });

  it("remembers that a 504 after a refused try may have gone out", async () => {
    const { provider, urls } = setup([tokenReply(), reply(503), reply(504)]);
    expect(await failureOf(provider.send(TO, TEXT))).toMatchObject({ maybeSent: true });
    expect(urls()).toEqual(["token", "send", "send"]);
  });

  it("stops after three tries", async () => {
    const { provider, urls } = setup([tokenReply(), reply(503), reply(503), reply(503)]);
    const error = await failureOf(provider.send(TO, TEXT));
    expect(error).toMatchObject({ kind: "unavailable", maybeSent: false });
    expect(urls()).toHaveLength(4);
  });

  it("does not resend after a timeout or a network failure", async () => {
    const hanging = setup([tokenReply(), "hang"]);
    const pending = failureOf(hanging.provider.send(TO, TEXT));
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await pending).toMatchObject({ kind: "unknown", maybeSent: true });
    expect(hanging.urls()).toEqual(["token", "send"]);

    const broken = setup([tokenReply(), new Error(`connect failed for ${TO}`)]);
    const error = await failureOf(broken.provider.send(TO, TEXT));
    expect(error).toMatchObject({ kind: "unknown", maybeSent: true });
  });

  it.each([200, 500])("treats a %i as an unknown result, without resending", async (status) => {
    const { provider, urls } = setup([tokenReply(), reply(status, {})]);
    expect(await failureOf(provider.send(TO, TEXT))).toMatchObject({
      kind: "unknown",
      maybeSent: true,
    });
    expect(urls()).toEqual(["token", "send"]);
  });

  it("reports refused credentials, and knows nothing was sent", async () => {
    const { provider } = setup([reply(400, { error: "invalid_client" })]);
    expect(await failureOf(provider.send(TO, TEXT))).toMatchObject({
      kind: "auth",
      maybeSent: false,
    });
    const offline = setup([new Error("offline")]);
    expect(await failureOf(offline.provider.send(TO, TEXT))).toMatchObject({ maybeSent: false });
  });

  it("refuses a text over 160 characters before any request", async () => {
    const { provider, calls } = setup([]);
    expect(await failureOf(provider.send(TO, "a".repeat(161)))).toMatchObject({
      kind: "too_long",
      maybeSent: false,
    });
    expect(calls).toHaveLength(0);
  });
});

describe("getSmsProvider", () => {
  const ORANGE = {
    SMS_PROVIDER: "orange",
    ORANGE_SMS_CLIENT_ID: "id",
    ORANGE_SMS_CLIENT_SECRET: "s3cret",
  };

  it("names the missing credentials", () => {
    expect(() => getSmsProvider({ SMS_PROVIDER: "orange", ORANGE_SMS_CLIENT_ID: "id" })).toThrow(
      /ORANGE_SMS_CLIENT_SECRET/,
    );
  });

  it("keeps one Orange provider per set of credentials", () => {
    const first = getSmsProvider(ORANGE);
    expect(getSmsProvider({ ...ORANGE })).toBe(first);
    expect(getSmsProvider({ ...ORANGE, ORANGE_SMS_CLIENT_SECRET: "other" })).not.toBe(first);
  });

  it("allows Orange and refuses console in production", () => {
    const production = { APP_ENV: "production", PAYMENT_PROVIDER: "naboopay" };
    expect(() => getSmsProvider({ ...production, ...ORANGE })).not.toThrow();
    expect(() => getSmsProvider({ ...production, SMS_PROVIDER: "console" })).toThrow(/console/);
    expect(() => getSmsProvider({ ...production, SMS_PROVIDER: "other" })).toThrow(/SMS_PROVIDER/);
  });

  it("paces Orange under its 5 SMS per second", () => {
    expect(1000 / smsIntervalMs(ORANGE)).toBeLessThan(5);
    expect(smsIntervalMs({})).toBe(0);
  });
});
