// NabooPay API v2 adapter (DB-1, DT-3). Spec: .claude/skills/naboopay, notes in ARCHITECTURE.md §3.4.
// Runs on the server only (Convex actions): it holds the checkout key and the webhook secret.

import { hmacSha256Hex, timingSafeEqual } from "../hmac";
import { METHODS, type Method } from "../types";
import {
  PaymentProviderError,
  TRANSACTION_STATUSES,
  splitFullName,
  type CheckoutInput,
  type CheckoutResult,
  type PaymentProvider,
  type PayoutInfo,
  type PayoutInput,
  type PayoutList,
  type PayoutListItem,
  type PayoutOutcome,
  type PayoutResult,
  type TransactionInfo,
  type TransactionStatus,
} from "./types";

export const NABOOPAY_BASE_URL = "https://api.naboopay.com/api/v2";
/** Well under NabooPay's own limits; a checkout that takes longer is reported as failed. */
const REQUEST_TIMEOUT_MS = 10_000;
/** NabooPay's maximum page size. */
const LIST_LIMIT = 100;
/** Product names are free text; keep them readable on the checkout page. */
const MAX_PRODUCT_NAME = 100;

export interface NaboopayOptions {
  /** `NABOOPAY_CHECKOUT_KEY`, scope `checkout` (DT-4). */
  checkoutKey?: string;
  /**
   * `NABOOPAY_PAYOUT_KEY`, scopes `payout` and `read` (DT-4): the worker also reads the `main` balance
   * with it, which `payout` alone does not allow. Without it, nothing is ever sent.
   */
  payoutKey?: string;
  /** `NABOOPAY_WEBHOOK_SECRET`, from the webhook's page in the NabooPay dashboard. */
  webhookSecret?: string;
  /** Injected in tests. */
  fetch?: typeof fetch;
  baseUrl?: string;
}

function asPayoutOutcome(value: unknown, orderId: string): PayoutOutcome {
  if (value === "completed" || value === "pending" || value === "failed") return value;
  if (value === "cancelled") return "failed";
  // Anything else says nothing about the money: the worker marks it `unknown` and reconciles.
  throw new PaymentProviderError(`unexpected payout_status ${String(value)}`, undefined, orderId);
}

function asMethod(value: unknown): Method | undefined {
  return typeof value === "string" && (METHODS as readonly string[]).includes(value)
    ? (value as Method)
    : undefined;
}

function asStatus(value: unknown): TransactionStatus {
  if (typeof value === "string" && (TRANSACTION_STATUSES as readonly string[]).includes(value)) {
    return value as TransactionStatus;
  }
  throw new PaymentProviderError(`unexpected transaction_status ${String(value)}`);
}

export function createNaboopayProvider(options: NaboopayOptions): PaymentProvider {
  const doFetch = options.fetch ?? fetch;
  const baseUrl = options.baseUrl ?? NABOOPAY_BASE_URL;

  async function request(
    scope: "checkout" | "payout",
    method: "GET" | "POST" | "DELETE",
    path: string,
    body?: unknown,
  ) {
    const key = (scope === "payout" ? options.payoutKey : options.checkoutKey)?.trim();
    if (!key) {
      throw new PaymentProviderError(
        `NABOOPAY_${scope === "payout" ? "PAYOUT" : "CHECKOUT"}_KEY is not set`,
      );
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    let response: Response;
    try {
      response = await doFetch(`${baseUrl}${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${key}`,
          Accept: "application/json",
          ...(body === undefined ? {} : { "Content-Type": "application/json" }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: controller.signal,
      });
    } catch (error) {
      throw new PaymentProviderError(
        `NabooPay ${method} ${path} failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    } finally {
      clearTimeout(timer);
    }
    const text = await response.text();
    let data: unknown = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = null;
    }
    if (!response.ok) {
      const message =
        data && typeof data === "object" && "error" in data
          ? String(data.error)
          : text.slice(0, 200);
      throw new PaymentProviderError(
        `NabooPay ${method} ${path} → ${response.status}: ${message}`,
        response.status,
      );
    }
    return (data ?? {}) as Record<string, unknown>;
  }

  return {
    name: "naboopay",

    async createCheckout(input: CheckoutInput): Promise<CheckoutResult> {
      const data = await request("checkout", "POST", "/transactions", {
        method_of_payment: [input.method],
        products: [
          { name: input.causeTitle.slice(0, MAX_PRODUCT_NAME), price: input.amount, quantity: 1 },
        ],
        customer: {
          first_name: input.customer.firstName,
          last_name: input.customer.lastName,
          ...(input.customer.phone ? { phone: input.customer.phone } : {}),
        },
        success_url: input.successUrl,
        error_url: input.errorUrl,
        // Fees are deducted from what SUNUSOCIAL receives; funds are held in the app ledger (DT-3).
        fees_customer_side: false,
        is_escrow: false,
        is_merchant: false,
      });
      if (typeof data.order_id !== "string" || typeof data.checkout_url !== "string") {
        throw new PaymentProviderError("NabooPay checkout answer lacks order_id or checkout_url");
      }
      return { providerTxnId: data.order_id, checkoutUrl: data.checkout_url };
    },

    async verifyWebhook(rawBody, signature) {
      const secret = options.webhookSecret?.trim();
      if (!secret) {
        console.error("NABOOPAY_WEBHOOK_SECRET is not set: every webhook is refused");
        return false;
      }
      if (!signature) return false;
      const expected = await hmacSha256Hex(secret, rawBody);
      return timingSafeEqual(expected, signature.trim().toLowerCase());
    },

    async getTransaction(orderId): Promise<TransactionInfo> {
      const data = await request("checkout", "GET", `/transactions/${encodeURIComponent(orderId)}`);
      const amount = data.amount;
      if (typeof amount !== "number" || !Number.isSafeInteger(amount)) {
        throw new PaymentProviderError("NabooPay transaction answer lacks amount");
      }
      const fees = data.fees;
      return {
        status: asStatus(data.transaction_status),
        amount,
        fees:
          typeof fees === "number" && Number.isSafeInteger(fees) && fees >= 0 ? fees : undefined,
        method: asMethod(data.selected_payment_method),
      };
    },

    async cancelTransaction(orderId) {
      await request("checkout", "DELETE", `/transactions/${encodeURIComponent(orderId)}`);
    },

    async payout(input: PayoutInput): Promise<PayoutResult> {
      const { firstName, lastName } = splitFullName(input.name);
      const data = await request("payout", "POST", "/payouts", {
        selected_payment_method: input.method,
        amount: input.amount,
        recipient: { first_name: firstName, last_name: lastName, phone: input.phone },
        reason: input.reason,
      });
      if (typeof data.order_id !== "string") {
        throw new PaymentProviderError("NabooPay payout answer lacks order_id");
      }
      return { orderId: data.order_id, status: asPayoutOutcome(data.payout_status, data.order_id) };
    },

    async getPayout(orderId): Promise<PayoutInfo> {
      const data = await request("payout", "GET", `/payouts/${encodeURIComponent(orderId)}`);
      const status = data.payout_status;
      if (
        status !== "pending" &&
        status !== "completed" &&
        status !== "failed" &&
        status !== "cancelled"
      ) {
        throw new PaymentProviderError(`unexpected payout_status ${String(status)}`);
      }
      const phone = (data.recipient as { phone?: unknown } | null | undefined)?.phone;
      return {
        status,
        amount: typeof data.amount === "number" ? data.amount : undefined,
        phone: typeof phone === "string" ? phone : undefined,
      };
    },

    async listPayouts({ recipientPhone, since }): Promise<PayoutList> {
      const query = new URLSearchParams({
        recipient_phone: recipientPhone,
        start_date: new Date(since).toISOString(),
        limit: String(LIST_LIMIT),
      });
      const data = await request("payout", "GET", `/payouts?${query.toString()}`);
      if (!Array.isArray(data.payouts)) {
        throw new PaymentProviderError("NabooPay payout list answer lacks payouts");
      }
      const rows: unknown[] = data.payouts;
      const items: PayoutListItem[] = [];
      for (const row of rows) {
        if (row && typeof row === "object") {
          const r = row as Record<string, unknown>;
          if (typeof r.order_id === "string" && typeof r.amount === "number") {
            const createdAt = typeof r.created_at === "string" ? Date.parse(r.created_at) : NaN;
            items.push({
              orderId: r.order_id,
              amount: r.amount,
              status: String(r.payout_status),
              method: asMethod(r.selected_payment_method),
              createdAt: Number.isNaN(createdAt) ? undefined : createdAt,
            });
          }
        }
      }
      const total = (data.pagination as { total_count?: unknown } | undefined)?.total_count;
      const complete =
        items.length === rows.length &&
        rows.length < LIST_LIMIT &&
        (typeof total !== "number" || total <= rows.length);
      return { items, complete };
    },

    async getBalance(): Promise<number> {
      const data = await request("payout", "GET", "/accounts");
      const accounts = Array.isArray(data) ? data : (data as { accounts?: unknown }).accounts;
      const list = Array.isArray(accounts) ? accounts : [];
      const main = list.find(
        (a): a is Record<string, unknown> =>
          typeof a === "object" && a !== null && (a as Record<string, unknown>).name === "main",
      );
      const balance = main?.balance;
      if (typeof balance !== "number" || !Number.isFinite(balance)) {
        throw new PaymentProviderError("NabooPay accounts answer lacks the main balance");
      }
      return Math.trunc(balance);
    },
  };
}
