import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { evaluateAndAutoPause, isEnabled, MIN_TOUCHES_BEFORE_PAUSE } = require("../src/autoPause");

function dbWithCampaign({ delivered, optedOut, totalLeads, status = "running" }) {
  const acts = [];
  for (let i = 0; i < delivered; i += 1) {
    acts.push({ campaignId: "c1", leadId: `lead_${i % totalLeads}`, channel: "sms", status: "sent" });
  }
  const leads = [];
  for (let i = 0; i < totalLeads; i += 1) {
    leads.push({ id: `lead_${i}`, optedOut: i < optedOut });
  }
  return {
    campaigns: [{ id: "c1", name: "Test", status }],
    leads,
    activities: acts
  };
}

describe("autoPause", () => {
  let prev;
  beforeEach(() => { prev = process.env.AUTO_PAUSE_CAMPAIGNS; });
  afterEach(() => {
    if (prev === undefined) delete process.env.AUTO_PAUSE_CAMPAIGNS;
    else process.env.AUTO_PAUSE_CAMPAIGNS = prev;
  });

  it("is a no-op when disabled", async () => {
    delete process.env.AUTO_PAUSE_CAMPAIGNS;
    expect(isEnabled()).toBe(false);
    const db = dbWithCampaign({ delivered: 100, optedOut: 20, totalLeads: 100 });
    const r = await evaluateAndAutoPause(db);
    expect(r.paused).toEqual([]);
    expect(db.campaigns[0].status).toBe("running");
  });

  it("pauses a campaign with alarm-level opt-out rate", async () => {
    process.env.AUTO_PAUSE_CAMPAIGNS = "1";
    const db = dbWithCampaign({ delivered: 100, optedOut: 20, totalLeads: 100 });
    const r = await evaluateAndAutoPause(db);
    expect(r.paused).toHaveLength(1);
    expect(r.paused[0].campaignId).toBe("c1");
    expect(db.campaigns[0].status).toBe("paused");
    expect(db.campaigns[0].pauseReason).toBe("auto");
    expect(db.campaigns[0].pauseAlarms).toBeTruthy();
  });

  it("does not pause when below MIN_TOUCHES_BEFORE_PAUSE", async () => {
    process.env.AUTO_PAUSE_CAMPAIGNS = "1";
    const db = dbWithCampaign({ delivered: MIN_TOUCHES_BEFORE_PAUSE - 1, optedOut: 10, totalLeads: 20 });
    const r = await evaluateAndAutoPause(db);
    expect(r.paused).toEqual([]);
  });

  it("does not pause healthy campaigns", async () => {
    process.env.AUTO_PAUSE_CAMPAIGNS = "1";
    const db = dbWithCampaign({ delivered: 100, optedOut: 0, totalLeads: 100 });
    const r = await evaluateAndAutoPause(db);
    expect(r.paused).toEqual([]);
    expect(db.campaigns[0].status).toBe("running");
  });

  it("skips already-paused campaigns", async () => {
    process.env.AUTO_PAUSE_CAMPAIGNS = "1";
    const db = dbWithCampaign({ delivered: 100, optedOut: 20, totalLeads: 100, status: "paused" });
    const r = await evaluateAndAutoPause(db);
    expect(r.paused).toEqual([]);
  });
});
