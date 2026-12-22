// In-app notifications, with an optional SMS (DT-17). Email to organisations comes with the
// moderation notifications (Sprint 5).

import { v, type Infer } from "convex/values";

import { alertDeadline } from "../lib/bloodSlots";
import { getSmsProvider, SmsProviderError, smsIntervalMs, type SmsProvider } from "../lib/sms";
import type { NotificationKind } from "../lib/types";
import { maskPhone } from "../lib/validation";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { internalAction, internalMutation, type MutationCtx } from "./_generated/server";

/** Order in which waiting SMS go out: a large alert never delays the others. */
export const SMS_PRIORITY = { notification: 0, vitale: 1, urgente: 2, normale: 3 } as const;

export interface SmsMessage {
  to: string;
  text: string;
}

/**
 * Queues SMS to go out after the mutation commits. One worker (`drainSms`) sends them all, one at a
 * time, so their rate is held in a single place (DT-29).
 */
export async function scheduleSms(
  ctx: MutationCtx,
  messages: SmsMessage[],
  options: { priority?: number; alertId?: Id<"bloodAlerts"> } = {},
): Promise<void> {
  if (messages.length === 0) return;
  const { priority = SMS_PRIORITY.notification, alertId } = options;
  const queuedAt = Date.now();
  for (const { to, text } of messages) {
    await ctx.db.insert("smsQueue", { to, text, priority, alertId, queuedAt });
  }
  await wakeSmsWorker(ctx);
}

/** Starts the worker unless its job is waiting or running. A job that crashed counts as gone. */
async function wakeSmsWorker(ctx: MutationCtx): Promise<void> {
  const worker = await ctx.db.query("smsWorker").first();
  const job = worker && (await ctx.db.system.get(worker.jobId));
  if (job && (job.state.kind === "pending" || job.state.kind === "inProgress")) return;
  if (worker) await ctx.db.delete(worker._id);
  await startSmsWorker(ctx);
}

async function startSmsWorker(ctx: MutationCtx): Promise<void> {
  const jobId = await ctx.scheduler.runAfter(0, internal.notify.drainSms, {});
  await ctx.db.insert("smsWorker", { jobId });
}

async function clearSmsWorker(ctx: MutationCtx): Promise<void> {
  for (const row of await ctx.db.query("smsWorker").collect()) await ctx.db.delete(row._id);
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

/** A run hands over to a new one after this long, far from Convex's 10-minute action limit. */
const SMS_RUN_MS = 3 * 60 * 1000;
/** Calls of an ended alert deleted per transaction. */
const SMS_DROP_BATCH = 500;
/** A notification still waiting after this long (provider down) is dropped; it is in the app too. */
const SMS_MAX_WAIT_MS = 60 * 60 * 1000;

/**
 * The only sender of notification SMS. A failure on one number is logged and does not stop the
 * rest. When the provider cannot be used at all (missing or refused credentials), the message goes
 * back to the queue and the worker stops; the next notification or the cron starts it again.
 */
export const drainSms = internalAction({
  args: {},
  handler: async (ctx): Promise<void> => {
    const stopAt = Date.now() + SMS_RUN_MS;
    const intervalMs = smsIntervalMs();
    let provider: SmsProvider;
    try {
      provider = getSmsProvider();
    } catch (error) {
      console.error("SMS queue: provider is not usable:", error);
      await ctx.runMutation(internal.notify.suspendSms, {});
      return;
    }
    while (Date.now() < stopAt) {
      const message = await ctx.runMutation(internal.notify.claimSms, {});
      if (message === "empty") return;
      if (message === "dropped") continue;
      const startedAt = Date.now();
      try {
        await provider.send(message.to, message.text);
      } catch (error) {
        console.error(`SMS queue: failed for ${maskPhone(message.to)}`, error);
        if (error instanceof SmsProviderError && error.kind === "auth") {
          await ctx.runMutation(internal.notify.suspendSms, { message });
          return;
        }
      }
      const wait = startedAt + intervalMs - Date.now();
      if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
    }
    await ctx.runMutation(internal.notify.handOverSms, {});
  },
});

const queuedSmsV = v.object({
  to: v.string(),
  text: v.string(),
  priority: v.number(),
  alertId: v.optional(v.id("bloodAlerts")),
  queuedAt: v.number(),
});

/**
 * Takes the next message off the queue. It is deleted before it is sent: after a crash it is lost
 * rather than sent twice. An empty queue frees the worker in the same transaction, so a message
 * queued at that moment starts a new one.
 */
export const claimSms = internalMutation({
  args: {},
  handler: async (ctx): Promise<Infer<typeof queuedSmsV> | "empty" | "dropped"> => {
    const row = await ctx.db.query("smsQueue").withIndex("by_priority").first();
    if (!row) {
      await clearSmsWorker(ctx);
      return "empty";
    }
    const { to, text, priority, alertId, queuedAt } = row;
    if (alertId) {
      const alert = await ctx.db.get(alertId);
      if (!alert || alert.closed || alertDeadline(alert) <= Date.now()) {
        const calls = await ctx.db
          .query("smsQueue")
          .withIndex("by_alert", (q) => q.eq("alertId", alertId))
          .take(SMS_DROP_BATCH);
        for (const call of calls) await ctx.db.delete(call._id);
        console.log(`SMS queue: ${calls.length} call(s) dropped, the blood alert has ended`);
        return "dropped";
      }
    } else if (Date.now() - queuedAt > SMS_MAX_WAIT_MS) {
      await ctx.db.delete(row._id);
      console.error(`SMS queue: dropped a message for ${maskPhone(to)}, over 1 h late`);
      return "dropped";
    }
    await ctx.db.delete(row._id);
    return { to, text, priority, alertId, queuedAt };
  },
});

/** Stops the worker, putting back the message it could not send. */
export const suspendSms = internalMutation({
  args: { message: v.optional(queuedSmsV) },
  handler: async (ctx, { message }): Promise<void> => {
    if (message) await ctx.db.insert("smsQueue", message);
    await clearSmsWorker(ctx);
  },
});

export const handOverSms = internalMutation({
  args: {},
  handler: async (ctx): Promise<void> => {
    await clearSmsWorker(ctx);
    await startSmsWorker(ctx);
  },
});

/** Cron: restarts the worker if it stopped with messages waiting. */
export const resumeSms = internalMutation({
  args: {},
  handler: async (ctx): Promise<void> => {
    if (await ctx.db.query("smsQueue").first()) await wakeSmsWorker(ctx);
  },
});
