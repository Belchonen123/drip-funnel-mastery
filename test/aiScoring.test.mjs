import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const ai = require("../src/aiScoring");

describe("aiScoring.isEnabled", () => {
  let prevFlag, prevKey;
  beforeEach(() => {
    prevFlag = process.env.AI_LEAD_SCORING;
    prevKey = process.env.ANTHROPIC_API_KEY;
  });
  afterEach(() => {
    if (prevFlag === undefined) delete process.env.AI_LEAD_SCORING; else process.env.AI_LEAD_SCORING = prevFlag;
    if (prevKey === undefined) delete process.env.ANTHROPIC_API_KEY; else process.env.ANTHROPIC_API_KEY = prevKey;
  });

  it("requires both flag and key", () => {
    delete process.env.AI_LEAD_SCORING; delete process.env.ANTHROPIC_API_KEY;
    expect(ai.isEnabled()).toBe(false);
    process.env.AI_LEAD_SCORING = "1";
    expect(ai.isEnabled()).toBe(false);
    process.env.ANTHROPIC_API_KEY = "k";
    expect(ai.isEnabled()).toBe(true);
  });
});

describe("aiScoring.scoreLeadWithAi", () => {
  let prevFlag, prevKey;
  beforeEach(() => {
    prevFlag = process.env.AI_LEAD_SCORING;
    prevKey = process.env.ANTHROPIC_API_KEY;
  });
  afterEach(() => {
    if (prevFlag === undefined) delete process.env.AI_LEAD_SCORING; else process.env.AI_LEAD_SCORING = prevFlag;
    if (prevKey === undefined) delete process.env.ANTHROPIC_API_KEY; else process.env.ANTHROPIC_API_KEY = prevKey;
  });

  it("returns null when disabled", async () => {
    delete process.env.AI_LEAD_SCORING;
    expect(await ai.scoreLeadWithAi({ id: "L" }, [])).toBeNull();
  });

  it("short-circuits opted-out leads to cooling/stalled without an API call", async () => {
    process.env.AI_LEAD_SCORING = "1"; process.env.ANTHROPIC_API_KEY = "k";
    const r = await ai.scoreLeadWithAi({ id: "L", optedOut: true }, []);
    expect(r.aiStage).toBe("cooling");
    expect(r.aiIntent).toBe("stalled");
    expect(r.confidence).toBe(1);
  });

  it("returns null when no relevant activity exists", async () => {
    process.env.AI_LEAD_SCORING = "1"; process.env.ANTHROPIC_API_KEY = "k";
    expect(await ai.scoreLeadWithAi({ id: "L" }, [])).toBeNull();
  });
});
