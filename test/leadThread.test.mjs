import { describe, it, expect } from "vitest";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { buildThread, direction, normalizedType } = require("../src/leadThread");

const baseDb = () => ({
  campaigns: [{ id: "c1", name: "Outreach" }],
  leads: [{ id: "L" }],
  activities: [
    { id: "a1", leadId: "L", channel: "sms", status: "sent", title: "Opener", createdAt: "2026-01-01T10:00:00Z", campaignId: "c1" },
    { id: "a2", leadId: "L", channel: "sms", status: "received", title: "Inbound", body: "yes please", createdAt: "2026-01-01T10:05:00Z" },
    { id: "a3", leadId: "L", channel: "email", status: "sent", subject: "Demo", title: "Email 1", createdAt: "2026-01-02T09:00:00Z", campaignId: "c1" },
    { id: "a4", leadId: "L", channel: "sms", status: "log", provider: "extractor", title: "Lead enriched", detail: "set title", createdAt: "2026-01-01T10:05:01Z" },
    { id: "a5", leadId: "OTHER", channel: "sms", status: "sent", createdAt: "2026-01-01T11:00:00Z" }
  ]
});

describe("direction()", () => {
  it("classifies received -> lead", () => {
    expect(direction({ status: "received" })).toBe("lead");
  });
  it("classifies sent -> us", () => {
    expect(direction({ status: "sent" })).toBe("us");
  });
  it("classifies extractor logs as system", () => {
    expect(direction({ status: "log", provider: "extractor" })).toBe("system");
  });
  it("classifies ai_responder send as us", () => {
    expect(direction({ status: "sent", provider: "ai_responder" })).toBe("us");
  });
});

describe("normalizedType()", () => {
  it("maps received sms -> inbound_sms", () => {
    expect(normalizedType({ status: "received", channel: "sms" })).toBe("inbound_sms");
  });
  it("maps sent email -> outbound_email", () => {
    expect(normalizedType({ status: "sent", channel: "email" })).toBe("outbound_email");
  });
  it("maps extractor log -> enrichment", () => {
    expect(normalizedType({ provider: "extractor", status: "log" })).toBe("enrichment");
  });
});

describe("buildThread()", () => {
  it("returns only the requested lead's activities, oldest first", () => {
    const t = buildThread(baseDb(), "L");
    expect(t.map((e) => e.id)).toEqual(["a1", "a2", "a4", "a3"]);
    expect(t.find((e) => e.id === "a5")).toBeUndefined();
  });

  it("attaches campaign names where applicable", () => {
    const t = buildThread(baseDb(), "L");
    expect(t.find((e) => e.id === "a1").campaignName).toBe("Outreach");
    expect(t.find((e) => e.id === "a2").campaignName).toBeUndefined(); // inbound, no campaign
  });

  it("returns empty array for an unknown lead", () => {
    expect(buildThread(baseDb(), "NOPE")).toEqual([]);
  });
});
