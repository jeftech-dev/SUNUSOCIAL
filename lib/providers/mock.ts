// Mock payment provider for development, preview and tests (DB-1). Refused in production.
// The checkout page is the app's own simulator (/paiement/simulation/<donationId>), whose "Payer"
// button signs a webhook body with `sign` and sends it through the real webhook handler, so the
// signature check and `payments.recordPayment` run exactly as with NabooPay.

import { hmacSha256Hex, timingSafeEqual } from "../hmac";
import {
  PaymentProviderError,
  type CheckoutInput,
  type CheckoutResult,
  type PaymentProvider,
  type PayoutInfo,
  type PayoutList,
  type PayoutListItem,
  type PayoutResult,
  type TransactionInfo,
} from "./types";

/** Development-only signing key, used when NABOOPAY_WEBHOOK_SECRET is unset. */
export const MOCK_WEBHOOK_SECRET = "sunusocial-dev-mock-webhook-secret";

/** Default mock `main` balance (FCFA): large, so the balance check passes unless a test lowers it. */
const MOCK_DEFAULT_BALANCE = 1_000_000_000;

/**
 * Mock payouts never move real money. Behaviour is driven by `MOCK_PAYOUT_*` env vars so tests can
 * exercise every DT-4 branch deterministically without a stateful provider. The mock is refused in
 * production, so reading the environment here is safe.
 */
function mockPayoutEnv(env: Record<string, string | undefined> = process.env) {
  return {
    /**
     * ok | pending | conflict | timeout | server_error | fail (refused with a 400) | failed (order
     * created, then reported failed)
     */
    mode: env.MOCK_PAYOUT_MODE ?? "ok",
    /** The balance, or `error` for a key that may not read it (403). */
    balance: env.MOCK_PAYOUT_BALANCE ?? String(MOCK_DEFAULT_BALANCE),
    /**
     * What getPayout reports for given orders, before MOCK_PAYOUT_GET_STATUS: "id1=completed,id2=missing".
     * An amount and a number can follow the status: "id1=completed:5000:+221770000001".
     */
    orders: env.MOCK_PAYOUT_ORDERS,
    /**
     * What getPayout reports, `error` for a 503 or `missing` for a 404. By default a payout sent in `failed` mode reads
     * as failed and any other as completed.
     */
    getStatus: env.MOCK_PAYOUT_GET_STATUS,
    /** `error`: listPayouts answers 503. `partial`: it says that payouts are missing. */
    listMode: env.MOCK_PAYOUT_LIST_MODE,
    /** When set, listPayouts returns one item of this amount (reconciliation). */
    reconcileAmount: env.MOCK_PAYOUT_RECONCILE_AMOUNT,
    /** The status of that reconciliation item (default completed). */
    reconcileStatus: env.MOCK_PAYOUT_RECONCILE_STATUS ?? "completed",
    /** When set, listPayouts also returns a decoy item of this amount (same recipient). */
    reconcileDecoyAmount: env.MOCK_PAYOUT_RECONCILE_DECOY_AMOUNT,
  };
}

const FAILED_ORDER_PREFIX = "mockfailed_";

export const SIMULATOR_PATH = "/paiement/simulation";

export interface MockProvider extends PaymentProvider {
  /** The `X-Signature` the mock expects for `rawBody`. */
  sign(rawBody: string): Promise<string>;
}

export function mockOrderId(donationId: string): string {
  return `mock_${donationId}`;
}

export function createMockProvider(options: {
  siteUrl: string;
  webhookSecret?: string;
}): MockProvider {
  const secret = options.webhookSecret?.trim() || MOCK_WEBHOOK_SECRET;
  const sign = (rawBody: string) => hmacSha256Hex(secret, rawBody);

  return {
    name: "mock",
    sign,

    async createCheckout(input: CheckoutInput): Promise<CheckoutResult> {
      return {
        providerTxnId: mockOrderId(input.donationId),
        checkoutUrl: `${options.siteUrl}${SIMULATOR_PATH}/${input.donationId}`,
      };
    },

    async verifyWebhook(rawBody, signature) {
      if (!signature) return false;
      return timingSafeEqual(await sign(rawBody), signature.trim().toLowerCase());
    },

    // The mock never learns about payments by polling: the simulator drives the webhook. A
    // donation nobody pays in the simulator stays pending, and the 2-hour cleanup cancels it.
    async getTransaction(): Promise<TransactionInfo> {
      return { status: "pending", amount: 0 };
    },

    async cancelTransaction() {},

    async payout(): Promise<PayoutResult> {
      const { mode } = mockPayoutEnv();
      switch (mode) {
        case "pending":
          return { orderId: mockPayoutOrderId(), status: "pending" };
        case "conflict":
          throw new PaymentProviderError("mock: a payout is already in progress", 409);
        case "timeout":
          // No HTTP status: a network timeout. The worker must mark it `unknown`, never resend.
          throw new PaymentProviderError("mock: payout request timed out");
        case "server_error":
          throw new PaymentProviderError("mock: payout failed server-side", 503);
        case "failed":
          return { orderId: `${FAILED_ORDER_PREFIX}${mockPayoutOrderId()}`, status: "failed" };
        case "fail":
          throw new PaymentProviderError("mock: invalid payout request", 400);
        default:
          return { orderId: mockPayoutOrderId(), status: "completed" };
      }
    },

    async getPayout(orderId): Promise<PayoutInfo> {
      const env = mockPayoutEnv();
      const known = env.orders?.split(",").find((entry) => entry.startsWith(`${orderId}=`));
      const [getStatus, amount, phone] = known
        ? known.slice(orderId.length + 1).split(":")
        : [env.getStatus];
      if (getStatus === "error") throw new PaymentProviderError("mock: cannot read payout", 503);
      if (getStatus === "missing") throw new PaymentProviderError("mock: payout not found", 404);
      const status =
        getStatus === "pending" ||
        getStatus === "completed" ||
        getStatus === "failed" ||
        getStatus === "cancelled"
          ? getStatus
          : orderId.startsWith(FAILED_ORDER_PREFIX)
            ? "failed"
            : "completed";
      return { status, amount: amount ? Number(amount) : undefined, phone };
    },

    async listPayouts({ recipientPhone }): Promise<PayoutList> {
      const { reconcileAmount, reconcileStatus, reconcileDecoyAmount, listMode } = mockPayoutEnv();
      if (listMode === "error") throw new PaymentProviderError("mock: cannot list payouts", 503);
      const complete = listMode !== "partial";
      if (reconcileAmount === undefined) return { items: [], complete };
      const createdAt = Date.now();
      const items: PayoutListItem[] = [];
      // A decoy comes first, so a correct matcher must look past amount alone (it is already claimed).
      if (reconcileDecoyAmount !== undefined) {
        items.push({
          orderId: `mock_decoy_${recipientPhone}`,
          amount: Number(reconcileDecoyAmount),
          status: "completed",
          createdAt,
        });
      }
      items.push({
        orderId: `mock_recon_${recipientPhone}`,
        amount: Number(reconcileAmount),
        status: reconcileStatus,
        createdAt,
      });
      return { items, complete };
    },

    async getBalance(): Promise<number> {
      const { balance } = mockPayoutEnv();
      if (balance === "error") throw new PaymentProviderError("mock: balance refused", 403);
      return Math.trunc(Number(balance));
    },
  };
}

/** One id per payout, as NabooPay does: a retry gets a new one. */
function mockPayoutOrderId(): string {
  return `mockpay_${crypto.randomUUID()}`;
}
