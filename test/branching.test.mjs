import { describe, it, expect } from "vitest";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { enqueueBranch, findCampaignForLead } = require("../src/branching");
const { applyReplyToLead } = require("../server");

function makeDb() {
  return {
    campaigns: [{
      id: "cmp_1",
      name: "Test",
      branches: {
        interested: [
          { channel: "call", title: "Hot lead callback", delayMinutes: 0, body: "Call now" },
          { channel: "email", title: "Hot lead nurture", delayMinutes: 60, body: "Hi {{lead.name}}" }
        ],
        declined: [
          { channel: "email", title: "Re-engage in 30 days", delayMinutes: 60 * 24 * 30, body: "Still interested?" }
        ]
      }
    }],
    leads: [
      { id: "lead_1", name: "Ada", phone: "+15551234567", email: "a@x.com" }
    ],
    activities: [
      { id: "out1", leadId: "lead_1", campaignId: "cmp_1", channel: "sms", status: "sent", createdAt: "2026-05-01T10:00:00Z" },
      { id: "queued1", leadId: "lead_1", campaignId: "cmp_1", channel: "email", status: "queued", createdAt: "2026-05-01T10:00:00Z" }
    ]
  };
}

describe("findCampaignForLead", () => {
  it("returns the campaign tied to the lead's most recent outbound activity", () => {
    const db = makeDb();
    const c = findCampaignForLead(db, db.leads[0]);
    expect(c && c.id).toBe("cmp_1");
  });

  it("returns null when the lead has no activities", () => {
    const db = makeDb();
    expect(findCampaignForLead(db, { id: "no_acts" })).toBeNull();
  });
});

describe("enqueueBranch", () => {
  it("queues the matching branch sequence with computed dueAt", () => {
    const db = makeDb();
    const result = enqueueBranch(db, db.leads[0], "interested");
    expect(result.enqueued).toBe(2);
    expect(result.branchName).toBe("interested");
    const branchActs = db.activities.filter((a) => a.branch === "interested");
    expect(branchActs).toHaveLength(2);
    expect(branchActs[0].status).toBe("queued");
    expect(branchActs[0].leadId).toBe("lead_1");
    expect(branchActs[0].campaignId).toBe("cmp_1");
    expect(typeof branchActs[0].dueAt).toBe("string");
  });

  it("is a no-op for opt_out and unknown intents", () => {
    const db = makeDb();
    expect(enqueueBranch(db, db.leads[0], "opt_out").enqueued).toBe(0);
    expect(enqueueBranch(db, db.leads[0], "unknown").enqueued).toBe(0);
  });

  it("is a no-op when the campaign has no branches defined", () => {
    const db = makeDb();
    db.campaigns[0].branches = {};
    expect(enqueueBranch(db, db.leads[0], "interested").enqueued).toBe(0);
  });
});

describe("applyReplyToLead - branching integration", () => {
  it("queues the 'interested' branch and updates lead.nextAction", async () => {
    const db = makeDb();
    const result = await applyReplyToLead({
      db,
      lead: db.leads[0],
      channel: "sms",
      text: "Yes please",
      providerId: "SMx",
      fromNumber: "+15551234567",
      useAi: false
    });
    expect(result.classification.intent).toBe("interested");
    expect(result.branchEnqueued).toBe(2);
    expect(db.leads[0].nextAction).toMatch(/Branch 'interested'/);
    // Original queued touch is paused; branch touches are now in the timeline.
    const queuedBranch = db.activities.filter((a) => a.branch === "interested" && a.status === "queued");
    expect(queuedBranch).toHaveLength(2);
  });

  it("queues the 'declined' branch", async () => {
    const db = makeDb();
    const result = await applyReplyToLead({
      db,
      lead: db.leads[0],
      channel: "sms",
      text: "no thanks",
      providerId: "SMx",
      fromNumber: "+15551234567",
      useAi: false
    });
    expect(result.classification.intent).toBe("declined");
    expect(result.branchEnqueued).toBe(1);
  });

  it("does NOT branch on opt_out (still suppresses)", async () => {
    const db = makeDb();
    const result = await applyReplyToLead({
      db,
      lead: db.leads[0],
      channel: "sms",
      text: "STOP",
      providerId: "SMx",
      fromNumber: "+15551234567",
      useAi: false
    });
    expect(result.classification.intent).toBe("opt_out");
    expect(result.branchEnqueued).toBe(0);
    expect(db.leads[0].optedOut).toBe(true);
  });
});
