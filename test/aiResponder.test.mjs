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

describe("buildReplySubject", () => {
  it("uses inbound subject with Re: prefix", () => {
    expect(ai.buildReplySubject({ inboundSubject: "Quick question" })).toBe("Re: Quick question");
  });

  it("strips existing Re:/Fwd: prefix", () => {
    expect(ai.buildReplySubject({ inboundSubject: "Re: Quick question" })).toBe("Re: Quick question");
    expect(ai.buildReplySubject({ inboundSubject: "Fwd: Old thread" })).toBe("Re: Old thread");
    expect(ai.buildReplySubject({ inboundSubject: "RE: SHOUTING" })).toBe("Re: SHOUTING");
  });

  it("falls back to last outbound subject when inbound has none", () => {
    expect(ai.buildReplySubject({ lastSubject: "Demo invitation" })).toBe("Re: Demo invitation");
  });

  it("falls back to campaign name then a generic", () => {
    expect(ai.buildReplySubject({ campaignName: "Q2 Reactivation" })).toBe("Re: Q2 Reactivation");
    expect(ai.buildReplySubject({})).toBe("Re: Following up");
  });

  it("caps the subject length", () => {
    const long = "x".repeat(500);
    expect(ai.buildReplySubject({ inboundSubject: long }).length).toBeLessThanOrEqual(200);
  });
});

describe("lastOutboundEmailSubject", () => {
  it("returns the most recent email subject for the lead", () => {
    const db = { activities: [
      { leadId: "L", channel: "email", subject: "Newest", status: "sent" },
      { leadId: "L", channel: "email", subject: "Older", status: "sent" },
      { leadId: "OTHER", channel: "email", subject: "Wrong lead", status: "sent" }
    ] };
    expect(ai.lastOutboundEmailSubject(db, "L")).toBe("Newest");
  });

  it("ignores received and failed activities", () => {
    const db = { activities: [
      { leadId: "L", channel: "email", subject: "Inbound", status: "received" },
      { leadId: "L", channel: "email", subject: "Failed", status: "failed_permanent" }
    ] };
    expect(ai.lastOutboundEmailSubject(db, "L")).toBe("");
  });

  it("returns empty when no email activities exist", () => {
    expect(ai.lastOutboundEmailSubject({ activities: [] }, "L")).toBe("");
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

describe("leadFactsBlock - context enrichment", () => {
  it("includes every populated fact field", () => {
    const block = ai.leadFactsBlock({
      name: "Ada", title: "VP Marketing", company: "Acme",
      industry: "SaaS", companySize: "50",
      location: "NYC", timezone: "America/New_York",
      bestTime: "afternoons", decisionTimeline: "Q3", budget: "under $5k",
      objections: ["already use HubSpot"], competitors: ["HubSpot"],
      mentionedTopics: ["pricing", "demo"],
      aiStage: "hot", aiIntent: "evaluate", aiReason: "asked for demo",
      replySentiment: "interested"
    });
    expect(block).toContain("Ada");
    expect(block).toContain("VP Marketing");
    expect(block).toContain("America/New_York");
    expect(block.toLowerCase()).toContain("decision timeline");
    expect(block.toLowerCase()).toContain("budget hint");
    expect(block).toContain("HubSpot");
    expect(block.toLowerCase()).toContain("hot");
    expect(block.toLowerCase()).toContain("evaluate");
  });

  it("returns empty string for null lead", () => {
    expect(ai.leadFactsBlock(null)).toBe("");
  });

  it("only includes lines for present fields", () => {
    const block = ai.leadFactsBlock({ name: "Ada" });
    expect(block).toContain("Ada");
    expect(block).not.toContain("Industry");
    expect(block).not.toContain("Budget");
  });
});

describe("campaignBlock - context enrichment", () => {
  it("includes every populated campaign field plus booking link", () => {
    const block = ai.campaignBlock({
      name: "Q2 Reactivation", goal: "book demos", tone: "warm",
      audience: "SMB founders", offer: "free audit",
      summary: "Reactivate dormant leads with a quick audit",
      bookingUrl: "https://cal.com/test"
    });
    expect(block).toContain("Q2 Reactivation");
    expect(block).toContain("warm");
    expect(block).toContain("free audit");
    expect(block).toContain("https://cal.com/test");
  });

  it("handles null campaign", () => {
    expect(ai.campaignBlock(null)).toMatch(/none/i);
  });
});

describe("recentCallSummaries", () => {
  it("pulls Retell call summaries for the lead", () => {
    const db = { activities: [
      { leadId: "L", channel: "call", callSummary: "Asked about pricing and timeline" },
      { leadId: "L", channel: "call", callSummary: "Wants integration with HubSpot" },
      { leadId: "L", channel: "sms", body: "ignored" },
      { leadId: "OTHER", channel: "call", callSummary: "wrong lead" }
    ]};
    const out = ai.recentCallSummaries(db, "L");
    expect(out).toContain("Asked about pricing");
    expect(out).toContain("HubSpot");
    expect(out).not.toContain("wrong lead");
  });

  it("returns empty string when no calls exist", () => {
    expect(ai.recentCallSummaries({ activities: [] }, "L")).toBe("");
  });
});

describe("responderMode", () => {
  let prev;
  beforeEach(() => { prev = process.env.AI_AUTORESPONDER_MODE; });
  afterEach(() => {
    if (prev === undefined) delete process.env.AI_AUTORESPONDER_MODE;
    else process.env.AI_AUTORESPONDER_MODE = prev;
  });

  it("defaults to balanced", () => {
    delete process.env.AI_AUTORESPONDER_MODE;
    expect(ai.responderMode()).toBe("balanced");
  });

  it("accepts aggressive and conservative", () => {
    process.env.AI_AUTORESPONDER_MODE = "aggressive";
    expect(ai.responderMode()).toBe("aggressive");
    process.env.AI_AUTORESPONDER_MODE = "conservative";
    expect(ai.responderMode()).toBe("conservative");
  });

  it("falls back to balanced for unknown values", () => {
    process.env.AI_AUTORESPONDER_MODE = "yolo";
    expect(ai.responderMode()).toBe("balanced");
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
