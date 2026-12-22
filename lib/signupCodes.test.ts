import { describe, expect, it } from "vitest";

import { sendMissingCodes, type CodeRound, type CodeTarget } from "./signupCodes";

const CONTACT: CodeTarget = { purpose: "org_contact", phone: "+221771110000" };
const PAYOUT: CodeTarget = { purpose: "payout_number", phone: "+221772220000" };

function setup(lifetimeMs = 600_000) {
  const calls: string[] = [];
  const failing = new Set<string>();
  const round: CodeRound = new Map();
  const send = (targets: CodeTarget[]) =>
    sendMissingCodes(targets, round, async ({ phone }) => {
      calls.push(phone);
      if (failing.has(phone)) throw new Error("unavailable");
      return { to: phone, expiresAt: Date.now() + lifetimeMs };
    });
  return { calls, failing, send };
}

describe("sendMissingCodes", () => {
  it("resends only the code that failed", async () => {
    const { calls, failing, send } = setup();
    failing.add(PAYOUT.phone);
    await expect(send([CONTACT, PAYOUT])).rejects.toThrow("unavailable");
    failing.clear();
    const sent = await send([CONTACT, PAYOUT]);
    expect(calls).toEqual([CONTACT.phone, PAYOUT.phone, PAYOUT.phone]);
    expect(sent.map((code) => code.to)).toEqual([CONTACT.phone, PAYOUT.phone]);
  });

  it("sends every code again once a round is complete", async () => {
    const { calls, send } = setup();
    await send([CONTACT, PAYOUT]);
    await send([CONTACT, PAYOUT]);
    expect(calls).toHaveLength(4);
  });

  it("sends a new code to a corrected number, or when the first one expired", async () => {
    const corrected = setup();
    corrected.failing.add(PAYOUT.phone);
    await expect(corrected.send([CONTACT, PAYOUT])).rejects.toThrow();
    await corrected.send([{ ...CONTACT, phone: "+221773330000" }]);
    expect(corrected.calls.at(-1)).toBe("+221773330000");

    const expired = setup(0);
    expired.failing.add(PAYOUT.phone);
    await expect(expired.send([CONTACT, PAYOUT])).rejects.toThrow();
    expired.failing.clear();
    await expired.send([CONTACT, PAYOUT]);
    expect(expired.calls.filter((phone) => phone === CONTACT.phone)).toHaveLength(2);
  });
});
