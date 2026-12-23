import { describe, expect, it } from "vitest";

import {
  assessAttempts,
  ATTEMPT_WINDOW_MS,
  type AttemptFacts,
  hasUnexplainedPayout,
  isProvenUnpaid,
  isRefusal,
  matchAttempt,
} from "./payoutEvidence";
import type { PayoutListItem } from "./providers/types";

const START = 1_000_000_000_000;
const attempt = (over: Partial<AttemptFacts> = {}): AttemptFacts => ({
  number: 1,
  outcome: "unknown",
  amount: 5000,
  method: "wave",
  phone: "+221770000001",
  startedAt: START,
  ...over,
});
const item = (over: Partial<PayoutListItem> = {}): PayoutListItem => ({
  orderId: "a",
  amount: 5000,
  status: "failed",
  method: "wave",
  createdAt: START + 1000,
  ...over,
});
const list = (...items: PayoutListItem[]) => ({ items, complete: true });
const none = new Set<string>();

describe("isRefusal", () => {
  it.each([400, 401, 403, 429])("%i created nothing", (s) => expect(isRefusal(s)).toBe(true));
  it.each([undefined, 200, 404, 408, 409, 500, 502, 503])("%s proves nothing", (s) =>
    expect(isRefusal(s)).toBe(false),
  );
});

describe("isProvenUnpaid", () => {
  it.each(["refused", "conflict", "not_paid"] as const)("%s is proof", (outcome) =>
    expect(isProvenUnpaid({ outcome })).toBe(true),
  );
  it.each(["sending", "completed", "pending", "unknown"] as const)("%s is not", (outcome) =>
    expect(isProvenUnpaid({ outcome, orderId: "a" })).toBe(false),
  );
  it("failed needs the order id that can be read again", () => {
    expect(isProvenUnpaid({ outcome: "failed", orderId: "a" })).toBe(true);
    expect(isProvenUnpaid({ outcome: "failed" })).toBe(false);
  });
});

describe("matchAttempt", () => {
  it("finds the only payout that can be the attempt", () => {
    expect(matchAttempt(attempt(), list(item()), none)?.orderId).toBe("a");
  });
  it.each<[string, AttemptFacts, { items: PayoutListItem[]; complete: boolean }]>([
    ["an empty list", attempt(), list()],
    ["a partial list", attempt(), { items: [item()], complete: false }],
    ["two candidates", attempt(), list(item(), item({ orderId: "b" }))],
    ["another unresolved attempt", attempt({ rival: true }), list(item())],
    ["another amount", attempt(), list(item({ amount: 4999 }))],
    ["another method", attempt(), list(item({ method: "orange_money" }))],
    ["an older payout", attempt(), list(item({ createdAt: START - 120_000 }))],
    ["a later payout", attempt(), list(item({ createdAt: START + ATTEMPT_WINDOW_MS + 1 }))],
    ["a failure without date", attempt(), list(item({ createdAt: undefined }))],
    ["a failure of a legacy payout", attempt({ legacy: true }), list(item())],
  ])("refuses %s", (_label, a, l) => expect(matchAttempt(a, l, none)).toBeNull());

  it("skips payouts already accounted for", () => {
    const l = list(item(), item({ orderId: "b" }));
    expect(matchAttempt(attempt(), l, new Set(["a"]))?.orderId).toBe("b");
  });
});

describe("hasUnexplainedPayout", () => {
  it("sees any payout of the amount that is not known to be dead or ours", () => {
    expect(hasUnexplainedPayout([item({ status: "completed" })], 5000, none)).toBe(true);
    expect(hasUnexplainedPayout([item({ status: "processing" })], 5000, none)).toBe(true);
    expect(hasUnexplainedPayout([item({ status: "completed" })], 5000, new Set(["a"]))).toBe(false);
    expect(hasUnexplainedPayout([item({ status: "failed" })], 5000, none)).toBe(false);
    expect(hasUnexplainedPayout([item({ status: "completed", amount: 1 })], 5000, none)).toBe(
      false,
    );
  });
});

describe("assessAttempts", () => {
  type Row = Parameters<typeof assessAttempts>[0][number];
  const dead: Row = { outcome: "failed", orderId: "a" };
  const refused: Row = { outcome: "refused" };
  const paid: Row = { outcome: "completed", orderId: "b" };
  const pending: Row = { outcome: "pending", orderId: "c" };
  const unknown: Row = { outcome: "unknown" };
  const sending: Row = { outcome: "sending" };

  it.each<[string, Row[], ReturnType<typeof assessAttempts>]>([
    ["nothing sent", [], { state: "never_sent" }],
    ["all dead", [dead, refused], { state: "unpaid" }],
    ["one unknown", [dead, unknown], { state: "unresolved" }],
    ["a failure without order id", [{ outcome: "failed" }], { state: "unresolved" }],
    ["one pending", [unknown, pending], { state: "pending", orderId: "c" }],
    ["one in flight", [dead, sending], { state: "in_flight" }],
    ["one paid", [dead, paid], { state: "paid", orderId: "b", open: null }],
    ["paid and pending", [paid, pending], { state: "paid", orderId: "b", open: { orderId: "c" } }],
    ["paid and unknown", [paid, unknown], { state: "paid", orderId: "b", open: {} }],
  ])("%s", (_label, rows, expected) => expect(assessAttempts(rows)).toEqual(expected));
});
