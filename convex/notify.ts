// In-app notifications, with an optional SMS (DT-17). Email to organisations comes with the
// moderation notifications (Sprint 5).

import { v } from "convex/values";

import { getSmsProvider, SmsProviderError, smsIntervalMs } from "../lib/sms";
import type { NotificationKind } from "../lib/types";
import { maskPhone } from "../lib/validation";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { internalAction, type MutationCtx } from "./_generated/server";
import { reserveSlots } from "./lib/rateLimit";

/** Queue shared by all notification SMS, so together they stay under the provider's rate limit. */
const SMS_QUEUE_KEY = "sms:queue";
/** Small enough for a batch of slow sends to end within Convex's 10-minute action limit. */
const SMS_BATCH_SIZE = 25;

export interface SmsMessage {
  to: string;
  text: string;
}

/** Sends SMS after the mutation commits, spaced out as the provider requires. */
export async function scheduleSms(ctx: MutationCtx, messages: SmsMessage[]): Promise<void> {
  const intervalMs = smsIntervalMs();
  for (let i = 0; i < messages.length; i += SMS_BATCH_SIZE) {
    const batch = messages.slice(i, i + SMS_BATCH_SIZE);
    const delay =
      intervalMs > 0
        ? await reserveSlots(ctx, SMS_QUEUE_KEY, { slots: batch.length, intervalMs })
        : 0;
    await ctx.scheduler.runAfter(delay, internal.notify.sendSmsBatch, { messages: batch });
  }
}

export interface NotificationInput {
  userId: Id<"users">;
  kind: NotificationKind;
  title: string;
  body: string;
  link?: string;
  /** Also sent by SMS to the user's phone, after the mutation commits. */
  sms?: string;
}

export async function notifyUser(ctx: MutationCtx, input: NotificationInput): Promise<void> {
  const { sms, ...notification } = input;
  await ctx.db.insert("notifications", { ...notification, createdAt: Date.now() });
  if (sms) {
    const user = await ctx.db.get(input.userId);
    if (user?.phone) {
      await scheduleSms(ctx, [{ to: user.phone, text: sms }]);
    }
  }
}

/**
 * Sends SMS one after the other (notifications, blood-alert fan-out BLOOD-C). A failure on one
 * number is logged and does not stop the rest, unless the credentials are refused: then no other
 * message can go through either.
 */
export const sendSmsBatch = internalAction({
  args: { messages: v.array(v.object({ to: v.string(), text: v.string() })) },
  handler: async (_ctx, { messages }) => {
    const provider = getSmsProvider();
    const intervalMs = smsIntervalMs();
    for (const [index, { to, text }] of messages.entries()) {
      const startedAt = Date.now();
      try {
        await provider.send(to, text);
      } catch (error) {
        console.error(`SMS batch: failed for ${maskPhone(to)}`, error);
        if (error instanceof SmsProviderError && error.kind === "auth") {
          console.error(`SMS batch: stopped, ${messages.length - index - 1} message(s) not sent`);
          return;
        }
      }
      const wait = startedAt + intervalMs - Date.now();
      if (wait > 0 && index < messages.length - 1) {
        await new Promise((resolve) => setTimeout(resolve, wait));
      }
    }
  },
});
