// SMS one-time codes (DT-2): donor signup, organisation contact phone, payout-number check,
// login 2FA, donor password reset.
//
// - 6 digits, stored only as a keyed hash, valid 10 minutes, 5 attempts.
// - Per number and purpose: at most 3 codes in 10 minutes, 10 in 24 hours, and 60 s between two.
// - Codes sent to people who are not signed in also count toward a global daily cap (SMS_DAILY_CAP).
// - Checking never throws on a wrong code: a throw would roll back the attempt counter.
// - Signup codes are checked first (`verify`) and marked used in the same transaction that creates
//   the account (`claimOtp`), so a failed account creation leaves the code usable.

import { getAuthSessionId, getAuthUserId } from "@convex-dev/auth/server";
import { v } from "convex/values";

import { loadConfig } from "../lib/config";
import { getSmsProvider, SmsProviderError, type SmsProvider } from "../lib/sms";
import { fr } from "../lib/strings.fr";
import type { OtpPurpose } from "../lib/types";
import { maskPhone, normalizePhone } from "../lib/validation";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import {
  action,
  internalAction,
  internalMutation,
  internalQuery,
  mutation,
  type MutationCtx,
  type QueryCtx,
} from "./_generated/server";
import { logAudit } from "./audit";
import { hashOtp, randomOtpCode } from "./lib/crypto";
import { appError } from "./lib/errors";
import { hitRateLimit, releaseRateLimit, type RateLimitResult } from "./lib/rateLimit";
import { otpPurposeV } from "./validators";

export const OTP_TTL_MS = 10 * 60 * 1000;
export const OTP_MAX_ATTEMPTS = 5;
export const OTP_MAX_SENDS = 3;
export const OTP_SEND_WINDOW_MS = 10 * 60 * 1000;
export const OTP_MAX_SENDS_PER_DAY = 10;
export const OTP_DAY_MS = 24 * 60 * 60 * 1000;
export const OTP_COOLDOWN_MS = 60 * 1000;

/** Rate-limit key of the global daily cap on codes sent to people who are not signed in. */
export const SMS_DAILY_CAP_KEY = "sms:anonymous";

/** `codeHash` of a reset request whose code does not exist yet. No code can match it. */
const NO_CODE = "";

const ORG_ROLES = new Set(["structure", "hospital", "moderator"]);

export type OtpCheck = { ok: true } | { ok: false; reason: "invalid" | "expired" | "locked" };
export type OtpVerification =
  { ok: true; otpId: Id<"otpCodes"> } | { ok: false; reason: "invalid" | "expired" | "locked" };

export interface SendResult {
  channel: "sms";
  to: string;
  expiresAt: number;
}

// ---------------------------------------------------------------------------
// Sending
// ---------------------------------------------------------------------------

/**
 * Sends a code by SMS.
 * - `donor_signup`, `org_contact`, `payout_number`, `password_reset`: `phone` is required.
 * - `login_2fa`: no phone; the code goes to the signed-in account's phone and unlocks this session.
 *   Asking again within 60 s (e.g. after a page reload) keeps the code already sent.
 * The answer never reveals whether an account exists: `donor_signup` for a registered number sends
 * an "account exists" SMS instead of a code, and `password_reset` answers before anything looks the
 * number up (`deliverReset`).
 */
export const send = action({
  args: { purpose: otpPurposeV, phone: v.optional(v.string()) },
  handler: async (ctx, { purpose, phone: rawPhone }): Promise<SendResult> => {
    let phone: string;
    let userId: Id<"users"> | undefined;
    let sessionId: Id<"authSessions"> | undefined;
    let message: "code" | "accountExists" = "code";

    if (purpose === "login_2fa") {
      const authUserId = await getAuthUserId(ctx);
      const authSessionId = await getAuthSessionId(ctx);
      if (!authUserId || !authSessionId) {
        throw appError("UNAUTHENTICATED", fr.errors.notAuthenticated);
      }
      const target = await ctx.runQuery(internal.otp.loginTarget, { userId: authUserId });
      if (!target) throw appError("FORBIDDEN", fr.errors.forbidden);
      phone = target.phone;
      userId = authUserId;
      sessionId = authSessionId;
    } else {
      const normalized = rawPhone === undefined ? null : normalizePhone(rawPhone);
      if (!normalized) throw appError("VALIDATION", fr.errors.invalidPhone, "phone");
      phone = normalized;
      if (purpose === "donor_signup") {
        const donorExists = await ctx.runQuery(internal.otp.donorExists, { phone });
        if (donorExists) message = "accountExists";
      }
    }

    // Resolved first, for every number alike: a misconfigured provider must not consume a send,
    // nor answer differently for a number that has an account.
    let provider: SmsProvider;
    try {
      provider = getSmsProvider();
    } catch (error) {
      console.error("[otp] SMS provider is not usable:", error);
      throw appError("RATE_LIMITED", fr.errors.smsUnavailable);
    }

    // A reset code is created by `deliverReset`, so that no code goes through the scheduler.
    const code = purpose === "password_reset" ? null : randomOtpCode();
    const issued = await ctx.runMutation(internal.otp.issue, {
      purpose,
      phone,
      userId,
      sessionId,
      codeHash: code === null ? NO_CODE : await hashOtp(purpose, phone, code),
    });
    if (!issued.ok) {
      throw appError(
        "RATE_LIMITED",
        issued.reason === "cooldown"
          ? fr.errors.otpCooldown(Math.ceil(issued.retryAfterMs / 1000))
          : issued.reason === "unavailable"
            ? fr.errors.smsUnavailable
            : fr.errors.otpRateLimited,
      );
    }
    if (!issued.reused && code !== null) {
      try {
        await provider.send(phone, message === "code" ? fr.sms.code(code) : fr.sms.accountExists);
      } catch (error) {
        console.error(`[otp] ${purpose} SMS failed:`, error);
        // The SMS may still arrive: its code is valid, so the person must reach the code step.
        if (!mayHaveBeenSent(error)) {
          await ctx.runMutation(internal.otp.markSendFailed, { otpId: issued.otpId });
          throw appError("RATE_LIMITED", fr.errors.smsUnavailable);
        }
      }
    }
    return { channel: "sms", to: maskPhone(phone), expiresAt: issued.expiresAt };
  },
});

const mayHaveBeenSent = (error: unknown) => error instanceof SmsProviderError && error.maybeSent;

/**
 * Second half of a `password_reset` request, run after the caller got its answer. Unknown numbers
 * go through it too and get a code nobody receives, so later checks behave the same for both.
 */
export const deliverReset = internalAction({
  args: { otpId: v.id("otpCodes"), phone: v.string() },
  handler: async (ctx, { otpId, phone }): Promise<void> => {
    const code = randomOtpCode();
    const { deliver } = await ctx.runMutation(internal.otp.prepareReset, {
      otpId,
      codeHash: await hashOtp("password_reset", phone, code),
    });
    if (!deliver) return;
    try {
      await getSmsProvider().send(phone, fr.sms.code(code));
    } catch (error) {
      console.error("[otp] password_reset SMS failed:", error);
      if (!mayHaveBeenSent(error)) await ctx.runMutation(internal.otp.markSendFailed, { otpId });
    }
  },
});

/** Stores the code and says whether to send it: only to a donor, and within the daily cap. */
export const prepareReset = internalMutation({
  args: { otpId: v.id("otpCodes"), codeHash: v.string() },
  handler: async (ctx, { otpId, codeHash }): Promise<{ deliver: boolean }> => {
    const row = await ctx.db.get(otpId);
    if (!row) return { deliver: false };
    await ctx.db.patch(otpId, { codeHash });
    if (!(await isDonorPhone(ctx, row.phone))) return { deliver: false };
    if (!(await hitDailyCap(ctx, row.purpose)).ok) {
      await ctx.db.patch(otpId, { sendFailedAt: Date.now() });
      return { deliver: false };
    }
    return { deliver: true };
  },
});

export const loginTarget = internalQuery({
  args: { userId: v.id("users") },
  handler: async (ctx, { userId }) => {
    const user = await ctx.db.get(userId);
    if (!user || user.disabled || !ORG_ROLES.has(user.role) || !user.phone) return null;
    return { phone: user.phone };
  },
});

export const donorExists = internalQuery({
  args: { phone: v.string() },
  handler: (ctx, { phone }): Promise<boolean> => isDonorPhone(ctx, phone),
});

async function isDonorPhone(ctx: QueryCtx, phone: string): Promise<boolean> {
  const users = await ctx.db
    .query("users")
    .withIndex("phone", (q) => q.eq("phone", phone))
    .collect();
  return users.some((u) => u.role === "donor");
}

/** Counts one code sent to someone who is not signed in toward `SMS_DAILY_CAP`. */
async function hitDailyCap(ctx: MutationCtx, purpose: OtpPurpose): Promise<RateLimitResult> {
  const cap = await hitRateLimit(ctx, SMS_DAILY_CAP_KEY, {
    max: loadConfig(process.env).smsDailyCap,
    windowMs: OTP_DAY_MS,
  });
  if (!cap.ok) console.error(`[otp] SMS daily cap reached; refusing ${purpose} codes`);
  return cap;
}

export const issue = internalMutation({
  args: {
    purpose: otpPurposeV,
    phone: v.string(),
    userId: v.optional(v.id("users")),
    sessionId: v.optional(v.id("authSessions")),
    codeHash: v.string(),
  },
  handler: async (
    ctx,
    args,
  ): Promise<
    | { ok: true; otpId: Id<"otpCodes">; expiresAt: number; reused: boolean }
    | { ok: false; reason: "cooldown" | "limit" | "unavailable"; retryAfterMs: number }
  > => {
    const now = Date.now();
    const sends = await ctx.db
      .query("otpCodes")
      .withIndex("by_phone_purpose", (q) => q.eq("phone", args.phone).eq("purpose", args.purpose))
      .order("desc")
      .filter((q) => q.gt(q.field("_creationTime"), now - OTP_DAY_MS))
      .collect();
    // A failed send skips the 60 s wait and the daily limit, but counts toward the 10-minute one.
    // Not for a reset: only registered numbers can fail, and the limits must not tell them apart.
    const counts = (row: Doc<"otpCodes">) =>
      row.sendFailedAt === undefined || row.purpose === "password_reset";
    const today = sends.filter(counts);
    const last = sends[0] && counts(sends[0]) ? sends[0] : undefined;
    if (last && now - last._creationTime < OTP_COOLDOWN_MS) {
      // A reload of the 2FA step: the code sent to this session moments ago is still good.
      if (
        args.sessionId !== undefined &&
        last.sessionId === args.sessionId &&
        last.usedAt === undefined &&
        last.attempts < OTP_MAX_ATTEMPTS
      ) {
        return { ok: true, otpId: last._id, expiresAt: last.expiresAt, reused: true };
      }
      return {
        ok: false,
        reason: "cooldown",
        retryAfterMs: last._creationTime + OTP_COOLDOWN_MS - now,
      };
    }
    const recent = sends.filter((row) => row._creationTime > now - OTP_SEND_WINDOW_MS);
    if (recent.length >= OTP_MAX_SENDS) {
      const oldest = recent[recent.length - 1];
      return {
        ok: false,
        reason: "limit",
        retryAfterMs: oldest._creationTime + OTP_SEND_WINDOW_MS - now,
      };
    }
    if (today.length >= OTP_MAX_SENDS_PER_DAY) {
      const oldest = today[today.length - 1];
      return {
        ok: false,
        reason: "limit",
        retryAfterMs: oldest._creationTime + OTP_DAY_MS - now,
      };
    }
    // 2FA codes need a password first, so only anonymous sends count toward the global cap. A reset
    // counts in `prepareReset`, once the number is known to get an SMS.
    if (args.purpose !== "login_2fa" && args.purpose !== "password_reset") {
      const cap = await hitDailyCap(ctx, args.purpose);
      if (!cap.ok) return { ok: false, reason: "unavailable", retryAfterMs: cap.retryAfterMs };
    }
    const expiresAt = now + OTP_TTL_MS;
    const otpId = await ctx.db.insert("otpCodes", { ...args, attempts: 0, expiresAt });
    if (args.purpose === "password_reset") {
      await ctx.scheduler.runAfter(0, internal.otp.deliverReset, { otpId, phone: args.phone });
    }
    return { ok: true, otpId, expiresAt, reused: false };
  },
});

/** The SMS certainly did not go out: its code is void and the global cap gets the send back. */
export const markSendFailed = internalMutation({
  args: { otpId: v.id("otpCodes") },
  handler: async (ctx, { otpId }): Promise<void> => {
    const row = await ctx.db.get(otpId);
    if (!row || row.sendFailedAt !== undefined) return;
    await ctx.db.patch(otpId, { sendFailedAt: Date.now() });
    if (row.purpose !== "login_2fa") await releaseRateLimit(ctx, SMS_DAILY_CAP_KEY);
  },
});

// ---------------------------------------------------------------------------
// Checking
// ---------------------------------------------------------------------------

/**
 * Checks `code` against the latest code sent for this number and purpose (and session, for 2FA).
 * Counts a failed attempt, but does not mark the code used: see `claimOtp`.
 *
 * When the latest SMS did not go out, the code sent before it is still accepted. Attempts stay
 * counted on the latest request, so a failed send looks the same from outside as a delivered one.
 */
export async function verifyOtp(
  ctx: MutationCtx,
  args: { purpose: OtpPurpose; phone: string; code: string; sessionId?: Id<"authSessions"> },
): Promise<OtpVerification> {
  const requests = () =>
    ctx.db
      .query("otpCodes")
      .withIndex("by_phone_purpose", (q) => q.eq("phone", args.phone).eq("purpose", args.purpose))
      .order("desc");
  const latest = await requests().first();
  if (!latest || latest.usedAt !== undefined) return { ok: false, reason: "invalid" };
  if (args.sessionId !== undefined && latest.sessionId !== args.sessionId) {
    return { ok: false, reason: "invalid" };
  }
  if (latest.expiresAt <= Date.now()) return { ok: false, reason: "expired" };
  if (latest.attempts >= OTP_MAX_ATTEMPTS) return { ok: false, reason: "locked" };

  const hash = await hashOtp(args.purpose, args.phone, args.code);
  const wasSent = (row: Doc<"otpCodes">) =>
    row.sendFailedAt === undefined && row.codeHash !== NO_CODE;
  const sent = wasSent(latest)
    ? latest
    : await requests()
        .filter((q) =>
          q.and(q.eq(q.field("sendFailedAt"), undefined), q.neq(q.field("codeHash"), NO_CODE)),
        )
        .first();
  const usable =
    sent &&
    sent.usedAt === undefined &&
    sent.expiresAt > Date.now() &&
    sent.attempts < OTP_MAX_ATTEMPTS &&
    (args.sessionId === undefined || sent.sessionId === args.sessionId);
  if (!usable || hash !== sent.codeHash) {
    await ctx.db.patch(latest._id, { attempts: latest.attempts + 1 });
    return {
      ok: false,
      reason: latest.attempts + 1 >= OTP_MAX_ATTEMPTS ? "locked" : "invalid",
    };
  }
  return { ok: true, otpId: sent._id };
}

/**
 * Marks a verified code used. Throws if it was used or expired meanwhile, which rolls back the
 * caller's transaction (e.g. the account creation it belongs to).
 */
export async function claimOtp(ctx: MutationCtx, otpId: Id<"otpCodes">): Promise<void> {
  const row = await ctx.db.get(otpId);
  if (!row || row.usedAt !== undefined || row.expiresAt <= Date.now()) {
    throw appError("OTP_INVALID", fr.errors.otpInvalid);
  }
  await ctx.db.patch(otpId, { usedAt: Date.now() });
}

/** Verifies and marks used in one step (2FA, password reset). */
export async function checkOtp(
  ctx: MutationCtx,
  args: { purpose: OtpPurpose; phone: string; code: string; sessionId?: Id<"authSessions"> },
): Promise<OtpCheck> {
  const result = await verifyOtp(ctx, args);
  if (!result.ok) return result;
  await claimOtp(ctx, result.otpId);
  return { ok: true };
}

/** Verifies a code from an action without using it up; the caller claims it later. */
export const verify = internalMutation({
  args: { purpose: otpPurposeV, phone: v.string(), code: v.string() },
  handler: (ctx, args): Promise<OtpVerification> => verifyOtp(ctx, args),
});

/** Verifies and uses up a code from an action (password reset). */
export const consume = internalMutation({
  args: { purpose: otpPurposeV, phone: v.string(), code: v.string() },
  handler: (ctx, args): Promise<OtpCheck> => checkOtp(ctx, args),
});

export function otpErrorMessage(check: { reason: "invalid" | "expired" | "locked" }): string {
  return check.reason === "locked" ? fr.errors.otpLocked : fr.errors.otpInvalid;
}

/**
 * Second login step for structures, hospitals and moderators: unlocks the current session
 * (`authSessions.mfaVerifiedAt`). Returns the error instead of throwing, so attempts are counted.
 */
export const verifyLogin = mutation({
  args: { code: v.string() },
  handler: async (
    ctx,
    { code },
  ): Promise<{ ok: true } | { ok: false; error: { code: "OTP_INVALID"; message: string } }> => {
    const userId = await getAuthUserId(ctx);
    const sessionId = await getAuthSessionId(ctx);
    if (!userId || !sessionId) throw appError("UNAUTHENTICATED", fr.errors.notAuthenticated);
    const user = await ctx.db.get(userId);
    if (!user || user.disabled || !ORG_ROLES.has(user.role) || !user.phone) {
      throw appError("FORBIDDEN", fr.errors.forbidden);
    }
    const check = await checkOtp(ctx, {
      purpose: "login_2fa",
      phone: user.phone,
      code: code.trim(),
      sessionId,
    });
    if (!check.ok) {
      return { ok: false, error: { code: "OTP_INVALID", message: otpErrorMessage(check) } };
    }
    await ctx.db.patch(sessionId, { mfaVerifiedAt: Date.now() });
    await logAudit(ctx, {
      actorId: userId,
      action: "auth.mfa",
      targetTable: "authSessions",
      targetId: sessionId,
    });
    return { ok: true };
  },
});
