// SMS adapter (DB-7, DT-2, DT-29). Selected by SMS_PROVIDER.
// `console` prints messages to the Convex logs in development and preview; production refuses it.
// `orange` sends real SMS through the Orange SMS API.

import { assertProvidersAllowed, loadConfig, type SmsProviderName } from "../config";
import { createOrangeProvider } from "./orange";
import type { SmsProvider } from "./types";

export { SmsProviderError, type SmsProvider } from "./types";

type Env = Record<string, string | undefined>;

/**
 * Time between two notification SMS. Orange allows 5 per second; 4 leaves room for the sign-in
 * codes, which are never delayed.
 */
const MIN_INTERVAL_MS: Record<SmsProviderName, number> = { console: 0, orange: 250 };

const consoleProvider: SmsProvider = {
  async send(to, text) {
    console.log(`[SMS console] to ${to}: ${text}`);
  },
};

/** Kept between calls that share a runtime, so its token is reused. */
let orange: { key: string; provider: SmsProvider } | null = null;

export function getSmsProvider(env: Env = process.env): SmsProvider {
  const config = loadConfig(env);
  assertProvidersAllowed(config);
  if (config.smsProvider === "console") return consoleProvider;
  const options = {
    clientId: env.ORANGE_SMS_CLIENT_ID,
    clientSecret: env.ORANGE_SMS_CLIENT_SECRET,
    senderName: env.ORANGE_SMS_SENDER_NAME,
  };
  const key = JSON.stringify(options);
  if (orange?.key !== key) orange = { key, provider: createOrangeProvider(options) };
  return orange.provider;
}

export function smsIntervalMs(env: Env = process.env): number {
  return MIN_INTERVAL_MS[loadConfig(env).smsProvider];
}
