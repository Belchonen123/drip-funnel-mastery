import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const ai = require("../src/aiResponder");

describe("aiResponder.isEnabled", () => {
  let prevFlag, prevKey;
  beforeEach(() => {
    prevFlag = process.env.AI_AUTORESPONDER;
    prevKey = process.env.ANTHROPIC_API_KEY;
  });
  afterEach(() => {
    if (prevFlag === undefined) delete process.env.AI_AUTORESPONDER;
    else process.env.AI_AUTORESPONDER = prevFlag;
    if (prevKey === undefined) delete process.env.ANTHROPIC_API_KEY;
    else process.env.ANTHROPIC_API_KEY = prevKey;
  });

  it("is false when flag not set", () => {
    delete process.env.AI_AUTORESPONDER;
    process.env.ANTHROPIC_API_KEY = "k";
    expect(ai.isEnabled()).toBe(false);
  });

  it("is false when key missing", () => {
    process.env.AI_AUTORESPONDER = "1";
    delete process.env.ANTHROPIC_API_KEY;
    expect(ai.isEnabled()).toBe(false);
  });

  it("is true when both set", () => {
    process.env.AI_AUTORESPONDER = "1";
    process.env.ANTHROPIC_API_KEY = "k";
    expect(ai.isEnabled()).toBe(true);
  });
});

describe("aiResponder.countAiTurns", () => {
  it("counts only ai_responder activities for the lead", () => {
    const db = {
      activities: [
        { leadId: "L", provider: "ai_responder" },
        { leadId: "L", provider: "ai_responder" },
        { leadId: "L", provider: "twilio" },
        { leadId: "OTHER", provider: "ai_responder" }
      ]
    };
    expect(ai.countAiTurns(db, "L")).toBe(2);
  });
});

describe("aiResponder.status", () => {
  let prevFlag, prevKey;
  beforeEach(() => {
    prevFlag = process.env.AI_AUTORESPONDER;
    prevKey = process.env.ANTHROPIC_API_KEY;
  });
  afterEach(() => {
    if (prevFlag === undefined) delete process.env.AI_AUTORESPONDER; else process.env.AI_AUTORESPONDER = prevFlag;
    if (prevKey === undefined) delete process.env.ANTHROPIC_API_KEY; else process.env.ANTHROPIC_API_KEY = prevKey;
  });

  it("reports disabled when no flag", () => {
    delete process.env.AI_AUTORESPONDER;
    const s = ai.status();
    expect(s.enabled).toBe(false);
    expect(s.note).toMatch(/AI_AUTORESPONDER=1/);
  });

  it("flags exact-match requirement", () => {
    process.env.AI_AUTORESPONDER = "true";
    process.env.ANTHROPIC_API_KEY = "k";
    const s = ai.status();
    expect(s.enabled).toBe(false);
    expect(s.note).toMatch(/must be exactly/);
  });

  it("reports active when both set", () => {
    process.env.AI_AUTORESPONDER = "1";
    process.env.ANTHROPIC_API_KEY = "k";
    const s = ai.status();
    expect(s.enabled).toBe(true);
    expect(s.note).toMatch(/Active/);
  });
});

describe("aiResponder.maybeRespond", () => {
  let prevFlag, prevKey;
  beforeEach(() => {
    prevFlag = process.env.AI_AUTORESPONDER;
    prevKey = process.env.ANTHROPIC_API_KEY;
  });
  afterEach(() => {
    if (prevFlag === undefined) delete process.env.AI_AUTORESPONDER;
    else process.env.AI_AUTORESPONDER = prevFlag;
    if (prevKey === undefined) delete process.env.ANTHROPIC_API_KEY;
    else process.env.ANTHROPIC_API_KEY = prevKey;
  });

  it("skips when disabled", async () => {
    delete process.env.AI_AUTORESPONDER;
    const r = await ai.maybeRespond({ db: { activities: [] }, lead: { id: "L" }, campaign: {}, channel: "sms", replyText: "hi", sendSms: async () => ({}), sendEmail: async () => ({}) });
    expect(r.action).toBe("skipped");
  });

  it("hands off when turn cap reached", async () => {
    process.env.AI_AUTORESPONDER = "1";
    process.env.ANTHROPIC_API_KEY = "k";
    process.env.AI_MAX_TURNS_PER_LEAD = "2";
    const db = { activities: [
      { leadId: "L", provider: "ai_responder" },
      { leadId: "L", provider: "ai_responder" }
    ] };
    const r = await ai.maybeRespond({ db, lead: { id: "L" }, campaign: { name: "T" }, channel: "sms", replyText: "any", sendSms: async () => ({}), sendEmail: async () => ({}) });
    expect(r.action).toBe("handoff");
    expect(r.reason).toMatch(/turn cap/);
    delete process.env.AI_MAX_TURNS_PER_LEAD;
  });

  it("skips unsupported channels", async () => {
    process.env.AI_AUTORESPONDER = "1";
    process.env.ANTHROPIC_API_KEY = "k";
    const r = await ai.maybeRespond({ db: { activities: [] }, lead: { id: "L" }, campaign: {}, channel: "call", replyText: "hi", sendSms: async () => ({}), sendEmail: async () => ({}) });
    expect(r.action).toBe("skipped");
  });
});
