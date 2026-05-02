import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { recommend, statsForCampaign, deriveWarnings } = require("../src/recommendations");

function makeDb() {
  return {
    campaigns: [{ id: "c1", name: "Test", goal: "book", audience: "smb", offer: "demo", steps: [
      { channel: "call", title: "Opener", when: "Now", delayMinutes: 0, body: "x" },
      { channel: "sms",  title: "SMS",    when: "Now", delayMinutes: 0, body: "x" },
      { channel: "email",title: "Email",  when: "Now", delayMinutes: 0, body: "x" }
    ] }],
    leads: [
      { id: "l1", optedOut: false },
      { id: "l2", optedOut: true },
      { id: "l3", optedOut: false }
    ],
    activities: [
      { campaignId: "c1", leadId: "l1", channel: "call", scheduledFor: "Now", status: "started" },
      { campaignId: "c1", leadId: "l1", channel: "sms",  scheduledFor: "Now", status: "sent" },
      { campaignId: "c1", leadId: "l2", channel: "sms",  scheduledFor: "Now", status: "sent" },
      { campaignId: "c1", leadId: "l3", channel: "email",scheduledFor: "Now", status: "sent" },
      { campaignId: "c1", leadId: "l1", channel: "sms",  status: "received" }
    ]
  };
}

describe("statsForCampaign", () => {
  it("rolls up delivered/replied/optedOut/totalLeads", () => {
    const s = statsForCampaign(makeDb(), "c1");
    expect(s.delivered).toBe(4);
    expect(s.replied).toBe(1);
    expect(s.optedOut).toBe(1);
    expect(s.totalLeads).toBe(3);
    expect(s.replyRate).toBeCloseTo(0.25);
    expect(s.optOutRate).toBeCloseTo(1 / 3);
  });

  it("returns null for unknown campaigns", () => {
    expect(statsForCampaign(makeDb(), "nope")).toBeNull();
  });
});

describe("deriveWarnings", () => {
  it("flags an alarming opt-out rate", () => {
    const w = deriveWarnings({ totalLeads: 100, delivered: 100, replied: 1, optedOut: 8, optOutRate: 0.08, replyRate: 0.01 });
    expect(w.some((x) => x.severity === "alarm")).toBe(true);
  });

  it("flags healthy reply rate as info", () => {
    const w = deriveWarnings({ totalLeads: 100, delivered: 100, replied: 25, optedOut: 0, optOutRate: 0, replyRate: 0.25 });
    expect(w.some((x) => x.severity === "info")).toBe(true);
  });

  it("returns an info note when there are no leads yet", () => {
    const w = deriveWarnings({ totalLeads: 0, delivered: 0, replied: 0, optedOut: 0, replyRate: 0, optOutRate: 0 });
    expect(w[0].severity).toBe("info");
  });
});

describe("recommend - integration", () => {
  let prevKey;
  beforeEach(() => { prevKey = process.env.ANTHROPIC_API_KEY; delete process.env.ANTHROPIC_API_KEY; });
  afterEach(() => { if (prevKey !== undefined) process.env.ANTHROPIC_API_KEY = prevKey; });

  it("returns shape without aiAdvice when key is unset", async () => {
    const r = await recommend(makeDb(), "c1");
    expect(r.campaignId).toBe("c1");
    expect(r.summary).toMatch(/sent.*replies.*opt-outs/);
    expect(Array.isArray(r.touches)).toBe(true);
    expect(r.touches).toHaveLength(3);
    expect(r.aiAdvice).toBeNull();
  });

  it("returns error for unknown campaign", async () => {
    const r = await recommend(makeDb(), "nope");
    expect(r.error).toBe("campaign not found");
  });
});
