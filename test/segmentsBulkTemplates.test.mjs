import { describe, it, expect } from "vitest";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const segments = require("../src/segments");
const { applyBulk } = require("../src/bulkLeadActions");
const templates = require("../src/campaignTemplates");

function makeDb() {
  return {
    leads: [
      { id: "l1", name: "Ada", aiStage: "hot", score: 90, tags: [], stage: "Hot lead" },
      { id: "l2", name: "Bob", aiStage: "cold", score: 20, tags: [], stage: "New" },
      { id: "l3", name: "Cara", aiStage: "hot", score: 80, tags: ["existing"], stage: "Hot lead" }
    ],
    campaigns: [{
      id: "c1", name: "T", goal: "book", tone: "warm", summary: "x", audience: "smb", offer: "demo",
      steps: [
        { channel: "call", title: "Open", when: "Now", delayMinutes: 0, body: "x" },
        { channel: "sms", title: "SMS", when: "Now", delayMinutes: 0, body: "y" },
        { channel: "email", title: "Mail", when: "Now", delayMinutes: 0, body: "z", subject: "hi" }
      ],
      branches: { interested: [{ channel: "call", delayMinutes: 0, body: "hot" }] },
      bookingUrl: "https://cal.com/me"
    }]
  };
}

describe("segments", () => {
  it("creates and lists segments with live memberCount", () => {
    const db = makeDb();
    const seg = segments.createSegment(db, { name: "Hot", query: { aiStage: "hot" } });
    expect(seg.id).toMatch(/^seg_/);
    const list = segments.listSegments(db);
    expect(list).toHaveLength(1);
    expect(list[0].memberCount).toBe(2); // l1 + l3
  });

  it("rejects segments without a name", () => {
    expect(() => segments.createSegment(makeDb(), { query: {} })).toThrow(/name/);
  });

  it("returns matching leads for a segment", () => {
    const db = makeDb();
    const seg = segments.createSegment(db, { name: "Hot", query: { aiStage: "hot", score: { min: 85 } } });
    const leads = segments.segmentLeads(db, seg.id);
    expect(leads.map((l) => l.id)).toEqual(["l1"]);
  });

  it("updates and deletes segments", () => {
    const db = makeDb();
    const seg = segments.createSegment(db, { name: "Hot", query: { aiStage: "hot" } });
    const updated = segments.updateSegment(db, seg.id, { name: "Renamed" });
    expect(updated.name).toBe("Renamed");
    expect(segments.deleteSegment(db, seg.id)).toBe(true);
    expect(segments.listSegments(db)).toEqual([]);
  });
});

describe("bulkLeadActions", () => {
  it("rejects unsupported actions", () => {
    expect(() => applyBulk(makeDb(), ["l1"], "nope")).toThrow(/Unsupported/);
  });

  it("requires non-empty leadIds", () => {
    expect(() => applyBulk(makeDb(), [], "tag", "vip")).toThrow(/leadIds/);
  });

  it("tags multiple leads (de-dupes existing)", () => {
    const db = makeDb();
    const r = applyBulk(db, ["l1", "l3"], "tag", "vip");
    expect(r.applied).toBe(2);
    expect(db.leads.find((l) => l.id === "l1").tags).toContain("vip");
    expect(db.leads.find((l) => l.id === "l3").tags.sort()).toEqual(["existing", "vip"]);
  });

  it("opts out a batch and stamps optedOutAt", () => {
    const db = makeDb();
    const r = applyBulk(db, ["l1", "l2"], "optout");
    expect(r.applied).toBe(2);
    for (const l of db.leads.slice(0, 2)) {
      expect(l.optedOut).toBe(true);
      expect(l.optedOutAt).toBeTruthy();
      expect(l.stage).toBe("Opted out");
    }
  });

  it("clamps score to 0..100", () => {
    const db = makeDb();
    applyBulk(db, ["l2"], "score", 999);
    expect(db.leads.find((l) => l.id === "l2").score).toBe(100);
    applyBulk(db, ["l2"], "score", -50);
    expect(db.leads.find((l) => l.id === "l2").score).toBe(0);
  });

  it("deletes leads", () => {
    const db = makeDb();
    const r = applyBulk(db, ["l1", "l2"], "delete");
    expect(r.applied).toBe(2);
    expect(db.leads.map((l) => l.id)).toEqual(["l3"]);
  });
});

describe("campaignTemplates", () => {
  it("snapshots an existing campaign as a template", () => {
    const db = makeDb();
    const tpl = templates.saveFromCampaign(db, "c1", { name: "Reusable" });
    expect(tpl.name).toBe("Reusable");
    expect(tpl.steps).toHaveLength(3);
    expect(tpl.branches.interested).toHaveLength(1);
    expect(tpl.bookingUrl).toBe("https://cal.com/me");
    expect(tpl.sourceCampaignId).toBe("c1");
  });

  it("rejects saveFromCampaign for unknown id", () => {
    expect(() => templates.saveFromCampaign(makeDb(), "nope")).toThrow(/not found/);
  });

  it("instantiate returns a launch-ready payload with empty leads[]", () => {
    const db = makeDb();
    const tpl = templates.saveFromCampaign(db, "c1");
    const inst = templates.instantiate(db, tpl.id, { audience: "Override aud" });
    expect(inst.leads).toEqual([]);
    expect(inst.audience).toBe("Override aud");
    expect(inst.campaign.steps).toHaveLength(3);
    expect(inst.fromTemplateId).toBe(tpl.id);
  });

  it("createTemplate accepts inline payload", () => {
    const db = makeDb();
    const tpl = templates.createTemplate(db, { name: "Manual", steps: [{ channel: "sms", delayMinutes: 0, body: "hi" }] });
    expect(tpl.id).toMatch(/^tpl_/);
    expect(tpl.steps).toHaveLength(1);
  });

  it("rejects templates without a name", () => {
    expect(() => templates.createTemplate(makeDb(), {})).toThrow(/name/);
  });
});
