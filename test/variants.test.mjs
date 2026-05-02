import { describe, it, expect } from "vitest";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { pickVariantIndex, applyVariant } = require("../src/variants");

describe("pickVariantIndex", () => {
  it("returns 0 when count <= 1", () => {
    expect(pickVariantIndex("lead", "step", 1)).toBe(0);
    expect(pickVariantIndex("lead", "step", 0)).toBe(0);
  });

  it("is deterministic for the same (lead, step) pair", () => {
    const a = pickVariantIndex("lead_x", "cmp:0", 4);
    const b = pickVariantIndex("lead_x", "cmp:0", 4);
    expect(a).toBe(b);
  });

  it("spreads across variants", () => {
    const counts = [0, 0, 0];
    for (let i = 0; i < 600; i += 1) counts[pickVariantIndex(`lead_${i}`, "cmp:0", 3)] += 1;
    for (const c of counts) expect(c).toBeGreaterThan(100);
  });
});

describe("applyVariant", () => {
  it("returns the original step when no variants are defined", () => {
    const step = { channel: "email", body: "hi", subject: "Subj" };
    const out = applyVariant(step, "lead", "k");
    expect(out.variantIndex).toBeNull();
    expect(out.step.body).toBe("hi");
  });

  it("picks a variant deterministically", () => {
    const step = {
      channel: "email",
      body: "default",
      variants: [
        { body: "A", subject: "subA" },
        { body: "B", subject: "subB" }
      ]
    };
    const out = applyVariant(step, "lead_42", "k");
    expect(["A", "B"]).toContain(out.step.body);
    expect(out.variantIndex).toBeGreaterThanOrEqual(0);
    const again = applyVariant(step, "lead_42", "k");
    expect(again.variantIndex).toBe(out.variantIndex);
  });
});
