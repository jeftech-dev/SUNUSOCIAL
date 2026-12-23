import { describe, expect, it, vi } from "vitest";

import { createSingleFlight } from "./singleFlight";

describe("createSingleFlight", () => {
  it("ignores a second call while the first is running, then accepts a new one", async () => {
    const run = createSingleFlight();
    let finish = () => {};
    const task = vi.fn(() => new Promise<void>((resolve) => (finish = resolve)));
    const first = run(task);
    await run(task);
    expect(task).toHaveBeenCalledTimes(1);
    finish();
    await first;
    void run(task);
    expect(task).toHaveBeenCalledTimes(2);
  });

  it("accepts a new call after a failure", async () => {
    const run = createSingleFlight();
    await expect(run(() => Promise.reject(new Error("refused")))).rejects.toThrow("refused");
    const task = vi.fn(async () => {});
    await run(task);
    expect(task).toHaveBeenCalledOnce();
  });
});
