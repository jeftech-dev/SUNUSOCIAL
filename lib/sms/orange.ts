// Orange SMS API adapter (docs/PRODUCTION_LAUNCH.md section 3). Server only: it holds the client
// secret. The request format comes from Orange's Africa and Middle East guide and still has to be
// confirmed with a real send on a Senegalese account.

import { SmsProviderError, type SmsProvider } from "./types";
import { fitsInSms, SMS_MAX_LENGTH, toGsm7 } from "./text";

export const ORANGE_TOKEN_URL = "https://api.orange.com/oauth/v3/token";
/** Country sender address given by Orange for Senegal. */
const SENDER_ADDRESS = "tel:+2210000";
export const ORANGE_SEND_URL = `https://api.orange.com/smsmessaging/v1/outbound/${encodeURIComponent(SENDER_ADDRESS)}/requests`;

const REQUEST_TIMEOUT_MS = 10_000;
/** A token is dropped this long before it expires. */
const TOKEN_MARGIN_MS = 60_000;
/** Waits before the second and third tries, for the statuses below only. */
const RETRY_DELAYS_MS = [1_000, 3_000];
/** A 504 on a send is left out: the gateway gave up waiting, so the SMS may have gone out. */
const RETRYABLE = { token: new Set([429, 503, 504]), send: new Set([429, 503]) };
const EXPIRED_TOKEN_CODE = "42";

export interface OrangeOptions {
  /** `ORANGE_SMS_CLIENT_ID` and `ORANGE_SMS_CLIENT_SECRET`, from "MyApps" in the Orange portal. */
  clientId?: string;
  clientSecret?: string;
  /** `ORANGE_SMS_SENDER_NAME`: leave unset until Orange has approved the name. */
  senderName?: string;
  /** Injected in tests. */
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
}

interface Answer {
  status: number;
  data: unknown;
}

/** Orange's error code when it looks like one. Its messages are left out: they can quote the request. */
function errorCode(data: unknown): string | undefined {
  if (!data || typeof data !== "object") return undefined;
  const { code, requestError } = data as { code?: unknown; requestError?: unknown };
  let value = code;
  if (value === undefined && requestError && typeof requestError === "object") {
    for (const detail of Object.values(requestError)) {
      if (detail && typeof detail === "object" && "messageId" in detail) value = detail.messageId;
    }
  }
  const text = String(value ?? "");
  return /^([A-Z]{3})?\d{1,4}$/.test(text) ? text : undefined;
}

export function createOrangeProvider(options: OrangeOptions): SmsProvider {
  const doFetch = options.fetch ?? fetch;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const clientId = options.clientId?.trim();
  const clientSecret = options.clientSecret?.trim();
  const senderName = options.senderName?.trim();
  if (!clientId || !clientSecret) {
    throw new SmsProviderError(
      "config",
      "ORANGE_SMS_CLIENT_ID and ORANGE_SMS_CLIENT_SECRET are required when SMS_PROVIDER=orange",
    );
  }

  let token: { value: string; expiresAt: number } | null = null;

  /**
   * One request. A timeout or a network failure is not retried: an SMS that got no answer may have
   * been sent, and a second one costs money and confuses its reader.
   */
  async function once(step: "token" | "send", url: string, init: RequestInit): Promise<Answer> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      const response = await doFetch(url, { ...init, signal: controller.signal });
      const text = await response.text();
      let data: unknown = null;
      try {
        data = text ? JSON.parse(text) : null;
      } catch {
        // Not JSON: the status is enough.
      }
      return { status: response.status, data };
    } catch {
      throw new SmsProviderError(
        "unknown",
        `Orange SMS ${step}: ${controller.signal.aborted ? "timeout" : "network failure"}`,
        { maybeSent: step === "send" },
      );
    } finally {
      clearTimeout(timer);
    }
  }

  async function request(step: "token" | "send", url: string, init: RequestInit): Promise<Answer> {
    let answer = await once(step, url, init);
    for (const delay of RETRY_DELAYS_MS) {
      if (!RETRYABLE[step].has(answer.status)) break;
      await sleep(delay);
      answer = await once(step, url, init);
    }
    return answer;
  }

  function failure(step: "token" | "send", { status, data }: Answer): SmsProviderError {
    const code = errorCode(data);
    const message = `Orange SMS ${step} answered ${status}${code ? ` (code ${code})` : ""}`;
    if (status === 401) return new SmsProviderError("auth", message);
    if (status === 403) return new SmsProviderError("forbidden", message);
    if (status === 429 || status === 503) return new SmsProviderError("unavailable", message);
    if (status >= 400 && status < 500) {
      return new SmsProviderError(step === "token" ? "auth" : "rejected", message);
    }
    return new SmsProviderError(status === 504 ? "unavailable" : "unknown", message, {
      maybeSent: step === "send",
    });
  }

  async function getToken(): Promise<string> {
    if (token && Date.now() < token.expiresAt) return token.value;
    token = null;
    const answer = await request("token", ORANGE_TOKEN_URL, {
      method: "POST",
      headers: {
        Authorization: `Basic ${btoa(`${clientId}:${clientSecret}`)}`,
        "Content-Type": "application/x-www-form-urlencoded",
        Accept: "application/json",
      },
      body: "grant_type=client_credentials",
    });
    if (answer.status !== 200) throw failure("token", answer);
    const { access_token: value, expires_in: expiresIn } = (answer.data ?? {}) as {
      access_token?: unknown;
      expires_in?: unknown;
    };
    if (typeof value !== "string" || value === "") {
      throw new SmsProviderError("unknown", "Orange SMS token: no access_token in the answer");
    }
    // Without a usable lifetime the token serves this send only.
    const lifetimeMs = Number(expiresIn) * 1000;
    const usableMs = Number.isFinite(lifetimeMs) ? lifetimeMs - TOKEN_MARGIN_MS : 0;
    token = { value, expiresAt: Date.now() + usableMs };
    return value;
  }

  return {
    async send(to, text) {
      const message = toGsm7(text);
      if (!fitsInSms(message)) {
        throw new SmsProviderError(
          "too_long",
          `SMS text is over ${SMS_MAX_LENGTH} characters; nothing was sent`,
        );
      }
      const body = JSON.stringify({
        outboundSMSMessageRequest: {
          address: `tel:${to}`,
          senderAddress: SENDER_ADDRESS,
          ...(senderName ? { senderName } : {}),
          outboundSMSTextMessage: { message },
        },
      });
      const post = async () =>
        request("send", ORANGE_SEND_URL, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${await getToken()}`,
            "Content-Type": "application/json",
            Accept: "application/json",
          },
          body,
        });

      let answer = await post();
      if (answer.status === 401) {
        token = null;
        if (errorCode(answer.data) === EXPIRED_TOKEN_CODE) {
          answer = await post();
          if (answer.status === 401) token = null;
        }
      }
      if (answer.status !== 201) throw failure("send", answer);
    },
  };
}
