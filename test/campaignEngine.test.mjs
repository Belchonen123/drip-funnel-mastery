import { describe, it, expect } from "vitest";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { buildCampaignFast, normalizeAiCampaign, tryJson } = require("../src/campaignEngine");

describe("buildCampaignFast", () => {
  it("always emits a first wave with call, sms, and email at delay 0", () => {
    const c = buildCampaignFast("urgent demo push", "SMB founders", "free audit", 12);
    const firstWave = c.steps.filter((s) => s.delayMinutes === 0).map((s) => s.channel);
    expect(firstWave).toEqual(expect.arrayContaining(["call", "sms", "email"]));
  });

  it("respects desiredSteps", () => {
    expect(buildCampaignFast("x", "y", "z", 6).steps).toHaveLength(6);
  });

  it("infers tone for premium audiences", () => {
    expect(buildCampaignFast("luxury concierge premium", "", "", 5).tone).toMatch(/polished/);
  });
});

describe("tryJson", () => {
  it("extracts a JSON object from surrounding noise", () => {
    expect(tryJson('preamble {"a":1} trailer')).toEqual({ a: 1 });
  });

  it("returns null when no JSON object present", () => {
    expect(tryJson("nothing here")).toBeNull();
  });
});

describe("normalizeAiCampaign", () => {
  const fallback = {
    name: "Fallback",
    goal: "g",
    tone: "t",
    summary: "s",
    generatedBy: "rules",
    steps: [
      { channel: "call", title: "c", when: "w", delayMinutes: 0, body: "b" },
      { channel: "sms", title: "c", when: "w", delayMinutes: 0, body: "b" },
      { channel: "email", title: "c", when: "w", delayMinutes: 0, body: "b" }
    ]
  };

  it("falls back when first wave is incomplete", () => {
    const candidate = { steps: [{ channel: "email", body: "x" }] };
    expect(normalizeAiCampaign(candidate, fallback).generatedBy).toBe("rules");
  });

  it("forces first-wave delays to 0 when present", () => {
    const candidate = {
      steps: [
        { channel: "call", body: "x", delayMinutes: 999 },
        { channel: "sms", body: "x", delayMinutes: 999 },
        { channel: "email", body: "x", delayMinutes: 999 }
      ]
    };
    const out = normalizeAiCampaign(candidate, fallback);
    expect(out.steps.slice(0, 3).every((s) => s.delayMinutes === 0)).toBe(true);
  });
});
