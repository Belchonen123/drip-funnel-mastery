import { describe, it, expect } from "vitest";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { pauseCampaign, resumeCampaign, updateCampaignAgent } = require("../src/campaignControls");

function makeDb() {
  return {
    campaigns: [
      { id: "c1", name: "Test", status: "running", retellAgentId: "agent_old" },
      { id: "c2", name: "Other", status: "running" }
    ],
    activities: [
      { id: "a1", campaignId: "c1", status: "queued" },
      { id: "a2", campaignId: "c1", status: "waiting_email" },
      { id: "a3", campaignId: "c1", status: "paused_call_not_connected" },
      { id: "a4", campaignId: "c1", status: "sent" },
      { id: "a5", campaignId: "c1", status: "received" },
      { id: "a6", campaignId: "c1", status: "failed_permanent" },
      { id: "a7", campaignId: "c2", status: "queued" }
    ]
  };
}

describe("pauseCampaign", () => {
  it("flips campaign status, pauses queued/waiting/not-connected, leaves run-state acts alone", () => {
    const db = makeDb();
    const r = pauseCampaign(db, "c1");
    expect(r.ok).toBe(true);
    expect(r.paused).toBe(3);
    expect(db.campaigns[0].status).toBe("paused");
    expect(db.campaigns[0].pausedAt).toBeTruthy();
    const byId = Object.fromEntries(db.activities.map((a) => [a.id, a]));
    expect(byId.a1.status).toBe("paused_campaign");
    expect(byId.a2.status).toBe("paused_campaign");
    expect(byId.a3.status).toBe("paused_campaign");
    expect(byId.a4.status).toBe("sent");          // already sent, untouched
    expect(byId.a5.status).toBe("received");      // inbound reply, untouched
    expect(byId.a6.status).toBe("failed_permanent"); // dead, untouched
    expect(byId.a7.status).toBe("queued");        // other campaign, untouched
  });

  it("is idempotent on an already-paused campaign", () => {
    const db = makeDb();
    pauseCampaign(db, "c1");
    const r = pauseCampaign(db, "c1");
    expect(r.alreadyPaused).toBe(true);
    expect(r.paused).toBe(0);
  });

  it("returns error for unknown campaign", () => {
    const r = pauseCampaign(makeDb(), "nope");
    expect(r.ok).toBe(false);
  });
});

describe("resumeCampaign", () => {
  it("restores paused_campaign activities back to queued", () => {
    const db = makeDb();
    pauseCampaign(db, "c1");
    const r = resumeCampaign(db, "c1");
    expect(r.ok).toBe(true);
    expect(r.resumed).toBe(3);
    expect(db.campaigns[0].status).toBe("running");
    expect(db.campaigns[0].pausedAt).toBeUndefined();
    expect(db.campaigns[0].resumedAt).toBeTruthy();
    const byId = Object.fromEntries(db.activities.map((a) => [a.id, a]));
    // All three pause-able statuses come back as `queued` (a3 used to be
    // paused_call_not_connected but resume folds them to queued).
    expect(byId.a1.status).toBe("queued");
    expect(byId.a2.status).toBe("queued");
    expect(byId.a3.status).toBe("queued");
  });

  it("pushes overdue dueAt to now after a long pause", () => {
    const db = makeDb();
    db.activities[0].dueAt = "2020-01-01T00:00:00.000Z";
    pauseCampaign(db, "c1");
    resumeCampaign(db, "c1");
    expect(new Date(db.activities[0].dueAt).getTime()).toBeGreaterThan(Date.now() - 5000);
  });

  it("is idempotent on a non-paused campaign", () => {
    const db = makeDb();
    const r = resumeCampaign(db, "c1");
    expect(r.alreadyRunning).toBe(true);
    expect(r.resumed).toBe(0);
  });
});

describe("updateCampaignAgent", () => {
  it("swaps retellAgentId", () => {
    const db = makeDb();
    const r = updateCampaignAgent(db, "c1", "  agent_new  ");
    expect(r.ok).toBe(true);
    expect(r.retellAgentId).toBe("agent_new");
    expect(db.campaigns[0].retellAgentId).toBe("agent_new");
    expect(db.campaigns[0].updatedAt).toBeTruthy();
  });

  it("clears the override when given an empty string", () => {
    const db = makeDb();
    const r = updateCampaignAgent(db, "c1", "");
    expect(r.ok).toBe(true);
    expect(db.campaigns[0].retellAgentId).toBe("");
  });

  it("returns error for unknown campaign", () => {
    expect(updateCampaignAgent(makeDb(), "nope", "x").ok).toBe(false);
  });
});
