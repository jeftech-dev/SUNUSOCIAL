/// <reference types="vite/client" />
// What a visitor without a session may call (DB-19): the three cause reads are tested in
// causes.test.ts; everything around them must still refuse.
import { convexTest } from "convex-test";
import { describe, expect, it } from "vitest";

import { api, internal } from "./_generated/api";
import schema from "./schema";

const modules = import.meta.glob("./**/*.ts");

async function seeded() {
  const t = convexTest(schema, modules);
  await t.action(internal.seed.run, { fetchImages: false });
  return t;
}

async function codeOf(promise: Promise<unknown>): Promise<string | undefined> {
  try {
    await promise;
    return undefined;
  } catch (error) {
    const data = (error as { data?: unknown }).data;
    return (typeof data === "string" ? JSON.parse(data) : (data as object))?.code;
  }
}

const firstPage = { paginationOpts: { numItems: 10, cursor: null } };

describe("a visitor without a session", () => {
  it("cannot donate, and no donation row is left behind", async () => {
    const t = await seeded();
    const { page } = await t.query(api.causes.list, firstPage);
    const count = () => t.run(async (ctx) => (await ctx.db.query("donations").collect()).length);
    const before = await count();
    expect(
      await codeOf(
        t.action(api.donations.createCheckout, {
          causeId: page[0].id,
          amount: 1000,
          method: "wave",
        }),
      ),
    ).toBe("UNAUTHENTICATED");
    expect(await count()).toBe(before);
  });

  it("cannot read or act on donations", async () => {
    const t = await seeded();
    const donationId = await t.run(async (ctx) => (await ctx.db.query("donations").first())!._id);
    const calls = [
      t.query(api.donations.status, { donationId }),
      t.query(api.donations.mine, firstPage),
      t.query(api.donations.impact, {}),
      t.action(api.donations.refreshStatus, { donationId }),
      t.action(api.payments.simulatePayment, { donationId, outcome: "paid" }),
    ];
    for (const call of calls) expect(await codeOf(call)).toBe("UNAUTHENTICATED");
  });

  it("cannot read any blood data", async () => {
    const t = await seeded();
    const target = { bloodTypes: [], anyType: true, targetCommunes: [] };
    const calls = [
      t.query(api.blood.alertsForDonor, { scope: "all" }),
      t.query(api.blood.hospitalOverview, {}),
      t.query(api.blood.getStock, {}),
      t.query(api.blood.previewRecipients, target),
      t.query(api.moderation.alerts, {}),
    ];
    for (const call of calls) expect(await codeOf(call)).toBe("UNAUTHENTICATED");
  });

  it("cannot read a structure's own cause views", async () => {
    const t = await seeded();
    const { page } = await t.query(api.causes.list, firstPage);
    const calls = [
      t.query(api.causes.mine, {}),
      t.query(api.causes.getOwned, { causeId: page[0].id }),
      t.query(api.causes.estimateNet, { goalAmount: 1000 }),
      t.mutation(api.causes.withdraw, { causeId: page[0].id }),
    ];
    for (const call of calls) expect(await codeOf(call)).toBe("UNAUTHENTICATED");
  });
});
