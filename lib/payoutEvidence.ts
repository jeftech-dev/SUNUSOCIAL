// What counts as proof that a payout attempt did not pay (DT-4). Pure rules, no I/O.
// NabooPay has no idempotency key, so a payout may only be sent again when every earlier attempt is
// proven unpaid. Silence is never proof: an empty or partial list, a timeout and a 5xx prove nothing.

import type { PayoutListItem } from "./providers/types";
import type { Method, PayoutAttemptOutcome } from "./types";

/** Clock difference tolerated between our servers and NabooPay's. */
export const CLOCK_SKEW_MS = 60 * 1000;
/** A NabooPay payout created later than this after our request is not that request's. */
export const ATTEMPT_WINDOW_MS = 5 * 60 * 1000;
/** No retry before this delay, so a payout NabooPay records late has time to show up. */
export const RETRY_DELAY_MS = ATTEMPT_WINDOW_MS;

/**
 * Documented answers that refuse the request itself: nothing was created. Anything else that is not
 * a 2xx or a 409 (timeouts, 5xx, undocumented codes) leaves the outcome unknown.
 */
const REFUSED_HTTP_STATUSES: ReadonlySet<number> = new Set([400, 401, 403, 429]);

export function isRefusal(status: number | undefined): boolean {
  return status !== undefined && REFUSED_HTTP_STATUSES.has(status);
}

export interface AttemptFacts {
  number: number;
  outcome: PayoutAttemptOutcome;
  orderId?: string;
  amount: number;
  method: Method;
  phone: string;
  startedAt: number;
  /** Rebuilt from a payout older than the attempt history: its real send time is unknown. */
  legacy?: boolean;
  /** Another unresolved attempt could own the same NabooPay payout (same number and amount). */
  rival?: boolean;
}

/**
 * Whether what we recorded about an attempt can support a retry. It is then checked again with
 * NabooPay: this alone never authorises a send.
 */
export function isProvenUnpaid(attempt: Pick<AttemptFacts, "outcome" | "orderId">): boolean {
  switch (attempt.outcome) {
    case "refused":
    case "conflict":
    case "not_paid":
      return true;
    case "failed":
      return attempt.orderId !== undefined;
    default:
      return false;
  }
}

/**
 * What all the attempts of a payout say together. Every decision about a payout (send, settle, wait,
 * fail) starts from this one answer, computed from the stored attempts (DT-4, state table).
 */
export type PayoutAssessment =
  /** Nothing ever left. */
  | { state: "never_sent" }
  /** `orderId` paid. `open`: another attempt can still pay (its order id, when known). */
  | { state: "paid"; orderId: string; open: { orderId?: string } | null }
  /** A request is on its way: only the worker that sent it may conclude. */
  | { state: "in_flight" }
  /** NabooPay still handles this order. */
  | { state: "pending"; orderId: string }
  /** At least one attempt may have paid, and nothing proves otherwise. */
  | { state: "unresolved" }
  /** Every attempt is proven unpaid. The only state, with `never_sent`, that allows a send. */
  | { state: "unpaid" };

export function assessAttempts(
  attempts: readonly Pick<AttemptFacts, "outcome" | "orderId">[],
): PayoutAssessment {
  if (attempts.length === 0) return { state: "never_sent" };
  const paid = attempts.find((a) => a.outcome === "completed" && a.orderId);
  if (paid?.orderId) {
    const open = attempts.find(
      (a) => a !== paid && a.outcome !== "completed" && !isProvenUnpaid(a),
    );
    return {
      state: "paid",
      orderId: paid.orderId,
      open: open ? { orderId: open.orderId } : null,
    };
  }
  if (attempts.some((a) => a.outcome === "sending")) return { state: "in_flight" };
  const pending = attempts.find((a) => a.outcome === "pending" && a.orderId);
  if (pending?.orderId) return { state: "pending", orderId: pending.orderId };
  return attempts.every(isProvenUnpaid) ? { state: "unpaid" } : { state: "unresolved" };
}

export const isDeadStatus = (status: string) => status === "failed" || status === "cancelled";

/**
 * The NabooPay payout an attempt without order id created, when exactly one can be it. `failed` is
 * only accepted with a creation date inside the attempt's window, because it will allow a retry.
 */
export function matchAttempt(
  attempt: AttemptFacts,
  list: { items: PayoutListItem[]; complete: boolean },
  claimed: ReadonlySet<string>,
): PayoutListItem | null {
  if (!list.complete || attempt.rival) return null;
  const from = attempt.startedAt - CLOCK_SKEW_MS;
  const until = attempt.legacy ? Infinity : attempt.startedAt + ATTEMPT_WINDOW_MS;
  const candidates = list.items.filter(
    (item) =>
      item.amount === attempt.amount &&
      !claimed.has(item.orderId) &&
      (item.method === undefined || item.method === attempt.method) &&
      (item.createdAt === undefined || (item.createdAt >= from && item.createdAt <= until)),
  );
  if (candidates.length !== 1) return null;
  const [match] = candidates;
  if (isDeadStatus(match.status) && (match.createdAt === undefined || attempt.legacy)) return null;
  return match;
}

/** A payout of this amount that is not known to have failed and that no payout of ours explains. */
export function hasUnexplainedPayout(
  items: PayoutListItem[],
  amount: number,
  claimed: ReadonlySet<string>,
): boolean {
  return items.some(
    (item) => item.amount === amount && !isDeadStatus(item.status) && !claimed.has(item.orderId),
  );
}
