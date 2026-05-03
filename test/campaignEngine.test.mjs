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

  it("keeps generated email subjects out of the email body", () => {
    const c = buildCampaignFast("teach people about investing platform", "local business owners", "investing platform strategy call", 12);
    const emails = c.steps.filter((step) => step.channel === "email");
    expect(emails.length).toBeGreaterThan(1);
    expect(emails.every((step) => step.subject && !/^Subject:/i.test(step.body))).toBe(true);
    expect(new Set(emails.map((step) => step.subject)).size).toBeGreaterThan(1);
  });

  it("keeps lead-facing copy focused on the prompt instead of internal campaign language", () => {
    const c = buildCampaignFast("teach math to parents", "parents", "15-minute tutoring assessment", 12);
    const leadFacing = JSON.stringify(c.steps.map((step) => ({
      title: step.title,
      subject: step.subject,
      body: step.body
    })));
    expect(leadFacing).not.toMatch(/\bdrip\b|\bcampaign\b|\bfunnel\b|\bCRM\b|\bautomation\b|\{\{campaign\.name\}\}/i);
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

  it("splits AI email Subject lines into the subject field", () => {
    const candidate = {
      steps: [
        { channel: "call", body: "call", delayMinutes: 0 },
        { channel: "sms", body: "sms", delayMinutes: 0 },
        { channel: "email", body: "Subject: Custom subject\n\nEmail body", delayMinutes: 0 }
      ]
    };
    const out = normalizeAiCampaign(candidate, fallback);
    const email = out.steps.find((step) => step.channel === "email");
    expect(email.subject).toBe("Custom subject");
    expect(email.body).toBe("Email body");
  });

  it("cleans internal terms from AI-generated lead-facing copy", () => {
    const candidate = {
      steps: [
        { channel: "call", title: "Campaign call", body: "Call about {{campaign.name}} drip campaign", delayMinutes: 0 },
        { channel: "sms", title: "Drip SMS", body: "This drip campaign helps {{lead.company}}", delayMinutes: 0 },
        { channel: "email", title: "CRM email", subject: "Campaign update", body: "Subject: Campaign update\n\nThis CRM automation is from {{campaign.name}}", delayMinutes: 0 }
      ]
    };
    const out = normalizeAiCampaign(candidate, fallback);
    const leadFacing = JSON.stringify(out.steps.map((step) => ({
      title: step.title,
      subject: step.subject,
      body: step.body
    })));
    expect(leadFacing).not.toMatch(/\bdrip\b|\bcampaign\b|\bfunnel\b|\bCRM\b|\bautomation\b|\{\{campaign\.name\}\}/i);
  });
});
