import { describe, it, expect } from "vitest";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { withDbLock, status } = require("../src/dbLock");

describe("withDbLock", () => {
  it("serializes overlapping calls", async () => {
    const order = [];
    const start = (label, ms) => withDbLock(label, async () => {
      order.push(`${label}:start`);
      await new Promise((r) => setTimeout(r, ms));
      order.push(`${label}:end`);
      return label;
    });

    const [a, b, c] = await Promise.all([start("A", 30), start("B", 5), start("C", 5)]);
    expect([a, b, c]).toEqual(["A", "B", "C"]);
    // Strict serialization: each end must come before the next start.
    expect(order).toEqual([
      "A:start", "A:end",
      "B:start", "B:end",
      "C:start", "C:end"
    ]);
  });

  it("does not poison the chain when a section throws", async () => {
    let rejection;
    try {
      await withDbLock("oops", async () => { throw new Error("boom"); });
    } catch (e) { rejection = e; }
    expect(rejection.message).toBe("boom");
    // Subsequent caller still runs.
    const result = await withDbLock("ok", async () => "still works");
    expect(result).toBe("still works");
  });

  it("returns a status snapshot", async () => {
    const s = status();
    expect(s).toHaveProperty("waiting");
    expect(s).toHaveProperty("peakWaiting");
    expect(s).toHaveProperty("currentlyHeldBy");
  });
});
