import { describe, it, expect } from "vitest";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { findFuzzyMatch, similarity, normalize, tokens, jaccard } = require("../src/leadDedupe");

describe("normalize / tokens", () => {
  it("strips punctuation and company suffixes", () => {
    expect(tokens("Acme Corp.")).toEqual(["acme"]);
    expect(tokens("The Acme, Inc.")).toEqual(["acme"]);
    expect(tokens("Acme & Co LLC")).toEqual(["acme"]);
  });
  it("lowercases and collapses whitespace", () => {
    expect(normalize("  John   SMITH  ")).toBe("john smith");
  });
});

describe("jaccard", () => {
  it("returns 1 when both sets are empty", () => {
    expect(jaccard([], [])).toBe(1);
  });
  it("returns 0 when one is empty", () => {
    expect(jaccard(["a"], [])).toBe(0);
  });
  it("counts overlap correctly", () => {
    expect(jaccard(["a", "b", "c"], ["b", "c", "d"])).toBeCloseTo(2 / 4);
  });
});

describe("similarity", () => {
  it("scores identical name+company at 1.0", () => {
    const s = similarity({ name: "John Smith", company: "Acme" }, { name: "John Smith", company: "Acme" });
    expect(s).toBe(1);
  });

  it("merges 'John Smith @ Acme' with 'J. Smith @ Acme Inc.'", () => {
    const s = similarity({ name: "John Smith", company: "Acme" }, { name: "J. Smith", company: "Acme Inc." });
    expect(s).toBeGreaterThan(0.6);
  });

  it("does NOT merge two different people at the same company", () => {
    const s = similarity({ name: "John Smith", company: "Acme" }, { name: "Jane Doe", company: "Acme" });
    expect(s).toBeLessThan(0.5);
  });

  it("returns 0 when both name and company are weak", () => {
    expect(similarity({ name: "Foo", company: "Bar" }, { name: "Baz", company: "Quux" })).toBe(0);
  });
});

describe("findFuzzyMatch", () => {
  const leads = [
    { id: "1", name: "John Smith", company: "Acme" },
    { id: "2", name: "Jane Doe", company: "Beta Corp" },
    { id: "3", name: "Alice Johnson", company: "Gamma LLC" }
  ];

  it("finds a near-match by name+company", () => {
    expect(findFuzzyMatch(leads, { name: "J. Smith", company: "Acme Inc." })).toBe(0);
  });

  it("returns -1 for an unrelated lead", () => {
    expect(findFuzzyMatch(leads, { name: "Bob Williams", company: "Different Co" })).toBe(-1);
  });

  it("returns -1 when name is too different even if company matches", () => {
    expect(findFuzzyMatch(leads, { name: "Bob Williams", company: "Acme" })).toBe(-1);
  });

  it("respects custom threshold", () => {
    // With a very low threshold even weak matches count.
    expect(findFuzzyMatch(leads, { name: "John", company: "Acm" }, 0.4)).toBe(0);
  });
});
