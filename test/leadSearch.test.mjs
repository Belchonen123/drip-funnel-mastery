import { describe, it, expect } from "vitest";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { matchLead, searchLeads } = require("../src/leadSearch");

const leads = [
  { id: "1", name: "Ada Lovelace", company: "Acme",   email: "ada@acme.com", phone: "+1...", stage: "Hot lead",
    aiStage: "hot", aiIntent: "evaluate", score: 85, timezone: "America/New_York",
    decisionTimeline: "Q3 2026", tags: ["vip"], objections: ["already use HubSpot"], competitors: ["HubSpot"],
    repliedAt: "2026-01-10T15:00:00Z", optedOut: false, location: "NYC", industry: "SaaS" },
  { id: "2", name: "Bob Smith", company: "Beta Co", email: "bob@beta.co", phone: "", stage: "New",
    aiStage: "cold", aiIntent: "explore", score: 30, optedOut: false },
  { id: "3", name: "Cara Diaz", company: "Gamma Inc", email: "", phone: "+15551234567", stage: "Opted out",
    aiStage: "cooling", optedOut: true, optedOutAt: "2026-01-09T00:00:00Z" }
];

describe("matchLead - basics", () => {
  it("matches all leads with empty query", () => {
    expect(leads.filter((l) => matchLead(l)).length).toBe(3);
  });

  it("free-text searches across name/email/company/notes/etc", () => {
    expect(leads.filter((l) => matchLead(l, { q: "ada" })).map((l) => l.id)).toEqual(["1"]);
    expect(leads.filter((l) => matchLead(l, { q: "Acme" })).map((l) => l.id)).toEqual(["1"]);
    expect(leads.filter((l) => matchLead(l, { q: "vip" })).map((l) => l.id)).toEqual(["1"]);
    expect(leads.filter((l) => matchLead(l, { q: "hubspot" })).map((l) => l.id)).toEqual(["1"]);
  });

  it("filters by exact stage", () => {
    expect(leads.filter((l) => matchLead(l, { stage: "Hot lead" })).map((l) => l.id)).toEqual(["1"]);
  });

  it("filters by aiStages any-of", () => {
    expect(leads.filter((l) => matchLead(l, { aiStages: ["hot", "ready"] })).map((l) => l.id)).toEqual(["1"]);
  });

  it("filters by score range", () => {
    expect(leads.filter((l) => matchLead(l, { score: { min: 50 } })).map((l) => l.id)).toEqual(["1"]);
    expect(leads.filter((l) => matchLead(l, { score: { max: 50 } })).map((l) => l.id).sort()).toEqual(["2", "3"]);
    expect(leads.filter((l) => matchLead(l, { score: { min: 20, max: 90 } })).map((l) => l.id).sort()).toEqual(["1", "2"]);
  });

  it("filters by timezone", () => {
    expect(leads.filter((l) => matchLead(l, { timezone: "America/New_York" })).map((l) => l.id)).toEqual(["1"]);
  });

  it("filters by hasReplied / optedOut / hasEmail / hasPhone", () => {
    expect(leads.filter((l) => matchLead(l, { hasReplied: true })).map((l) => l.id)).toEqual(["1"]);
    expect(leads.filter((l) => matchLead(l, { optedOut: true })).map((l) => l.id)).toEqual(["3"]);
    expect(leads.filter((l) => matchLead(l, { hasEmail: false })).map((l) => l.id)).toEqual(["3"]);
    expect(leads.filter((l) => matchLead(l, { hasPhone: false })).map((l) => l.id)).toEqual(["2"]);
  });

  it("filters by hasObjection / hasCompetitor (substring, case-insensitive)", () => {
    expect(leads.filter((l) => matchLead(l, { hasObjection: "hubspot" })).map((l) => l.id)).toEqual(["1"]);
    expect(leads.filter((l) => matchLead(l, { hasCompetitor: "HUBSPOT" })).map((l) => l.id)).toEqual(["1"]);
  });

  it("filters by tag", () => {
    expect(leads.filter((l) => matchLead(l, { tag: "VIP" })).map((l) => l.id)).toEqual(["1"]);
    expect(leads.filter((l) => matchLead(l, { tag: "missing" }))).toEqual([]);
  });

  it("filters by repliedAfter / repliedBefore", () => {
    expect(leads.filter((l) => matchLead(l, { repliedAfter: "2026-01-01T00:00:00Z" })).map((l) => l.id)).toEqual(["1"]);
    expect(leads.filter((l) => matchLead(l, { repliedBefore: "2026-01-01T00:00:00Z" }))).toEqual([]);
  });

  it("combines multiple filters (AND)", () => {
    expect(leads.filter((l) => matchLead(l, {
      aiStages: ["hot", "ready"],
      hasObjection: "hubspot",
      score: { min: 50 }
    })).map((l) => l.id)).toEqual(["1"]);
  });
});

describe("searchLeads", () => {
  it("returns paginated result with total", () => {
    const r = searchLeads(leads, {}, { limit: 2, offset: 1 });
    expect(r.total).toBe(3);
    expect(r.items).toHaveLength(2);
    expect(r.offset).toBe(1);
    expect(r.limit).toBe(2);
  });
});
