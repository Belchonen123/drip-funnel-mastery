import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { askClaudeJson, lastBalancedClose } = require("../src/claudeJson");

describe("lastBalancedClose", () => {
  it("returns the index of the matching brace", () => {
    expect(lastBalancedClose("{}")).toBe(1);
    expect(lastBalancedClose("{a:1}")).toBe(4);
    expect(lastBalancedClose("{a:{b:1}}")).toBe(8);
  });

  it("ignores braces inside string literals", () => {
    expect(lastBalancedClose('{"a":"hello{world}"}')).toBe(19);
  });

  it("handles escaped quotes inside strings", () => {
    expect(lastBalancedClose('{"a":"\\"}b"}')).toBe(11);
  });

  it("returns -1 for unbalanced", () => {
    expect(lastBalancedClose("{a:1")).toBe(-1);
    expect(lastBalancedClose("{")).toBe(-1);
  });
});

describe("askClaudeJson - gating", () => {
  let prev;
  beforeEach(() => { prev = process.env.ANTHROPIC_API_KEY; });
  afterEach(() => {
    if (prev === undefined) delete process.env.ANTHROPIC_API_KEY;
    else process.env.ANTHROPIC_API_KEY = prev;
  });

  it("returns null when no API key is set", async () => {
    delete process.env.ANTHROPIC_API_KEY;
    expect(await askClaudeJson("hi")).toBeNull();
  });
});
