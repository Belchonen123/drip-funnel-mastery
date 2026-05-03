import { describe, it, expect } from "vitest";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { applyReplyToLead, applyManualOptIn, normalizePhone, findLeadByPhone } = require("../server");

function makeDb() {
  return {
    campaigns: [],
    leads: [
      { id: "lead_1", name: "Ada", phone: "+1 (555) 123-4567", email: "", stage: "In sequence" }
    ],
    activities: [
      { id: "a1", leadId: "lead_1", channel: "email", status: "queued", body: "x" },
      { id: "a2", leadId: "lead_1", channel: "sms", status: "queued", body: "x" },
      { id: "a3", leadId: "lead_1", channel: "call", status: "started", body: "x" },
      { id: "a4", leadId: "other", channel: "email", status: "queued", body: "x" }
    ]
  };
}

describe("normalizePhone / findLeadByPhone", () => {
  it("strips formatting before matching", async () => {
    const db = makeDb();
    expect(normalizePhone("+1 (555) 123-4567")).toBe("+15551234567");
    expect(findLeadByPhone(db.leads, "5551234567")).toBe(-1);
    expect(findLeadByPhone(db.leads, "+15551234567")).toBe(0);
  });
});

describe("applyReplyToLead - opt-out", () => {
  it("flags lead, suppresses queued activities, leaves other leads alone", async () => {
    const db = makeDb();
    const result = await applyReplyToLead({ db, lead: db.leads[0], channel: "sms", text: "STOP", providerId: "SMx", fromNumber: "+15551234567" });

    expect(result.classification.intent).toBe("opt_out");
    expect(result.pausedCount).toBe(2);
    expect(db.leads[0].optedOut).toBe(true);
    expect(db.leads[0].stage).toBe("Opted out");

    const byId = Object.fromEntries(db.activities.filter((a) => a.id).map((a) => [a.id, a]));
    expect(byId.a1.status).toBe("paused_optout");
    expect(byId.a2.status).toBe("paused_optout");
    expect(byId.a3.status).toBe("started"); // already in-flight, untouched
    expect(byId.a4.status).toBe("queued"); // unrelated lead, untouched

    // Inbound reply itself is logged (top entry may be the auto-responder).
    const inbound = db.activities.find((a) => /Inbound sms reply/.test(a.title || ""));
    expect(inbound).toBeTruthy();
    expect(inbound.channel).toBe("sms");
  });

  it("manual opt-out uses the same STOP suppression path without SMS provider logging", async () => {
    const db = makeDb();
    const result = await applyReplyToLead({ db, lead: db.leads[0], channel: "manual", text: "STOP (manual)", providerId: null, fromNumber: "", useAi: false });

    expect(result.classification.intent).toBe("opt_out");
    expect(result.pausedCount).toBe(2);
    expect(db.leads[0].optedOut).toBe(true);
    expect(db.leads[0].nextAction).toBe("Suppressed - do not contact");
    expect(db.activities.find((a) => a.id === "a1").status).toBe("paused_optout");
    expect(db.activities.find((a) => a.id === "a2").status).toBe("paused_optout");
    expect(db.activities[0]).toMatchObject({
      channel: "manual",
      title: "Manual opt-out",
      provider: "crm"
    });
  });

  it("manual opt-in clears suppression and requeues opt-out-paused touches", async () => {
    const db = makeDb();
    await applyReplyToLead({ db, lead: db.leads[0], channel: "manual", text: "STOP (manual)", providerId: null, fromNumber: "", useAi: false });

    const result = applyManualOptIn(db, db.leads[0]);

    expect(result.requeuedCount).toBe(2);
    expect(db.leads[0].optedOut).toBe(false);
    expect(db.leads[0].optedOutAt).toBe("");
    expect(db.leads[0].stage).toBe("Replied");
    expect(db.activities.find((a) => a.id === "a1").status).toBe("queued");
    expect(db.activities.find((a) => a.id === "a2").status).toBe("queued");
    expect(db.activities.find((a) => a.id === "a3").status).toBe("started");
  });
});

describe("applyReplyToLead - interested", () => {
  it("marks Hot lead and pauses for human handoff", async () => {
    const db = makeDb();
    const result = await applyReplyToLead({ db, lead: db.leads[0], channel: "sms", text: "Yes please", providerId: "SMx", fromNumber: "+15551234567" });

    expect(result.classification.intent).toBe("interested");
    expect(db.leads[0].stage).toBe("Hot lead");
    expect(db.leads[0].optedOut).toBeUndefined();
    expect(result.pausedCount).toBe(2);
    const byId = Object.fromEntries(db.activities.filter((a) => a.id).map((a) => [a.id, a]));
    expect(byId.a1.status).toBe("paused_replied_interested");
  });
});

describe("applyReplyToLead - unknown", () => {
  it("logs reply but does not pause queued activities", async () => {
    const db = makeDb();
    const result = await applyReplyToLead({ db, lead: db.leads[0], channel: "sms", text: "huh?", providerId: "SMx", fromNumber: "+15551234567", useAi: false });

    expect(result.classification.intent).toBe("unknown");
    expect(result.pausedCount).toBe(0);
    const byId = Object.fromEntries(db.activities.filter((a) => a.id).map((a) => [a.id, a]));
    expect(byId.a1.status).toBe("queued");
    expect(db.leads[0].stage).toBe("Replied");
  });
});

describe("applyReplyToLead - unmatched lead", () => {
  it("still logs the inbound reply with leadId null", async () => {
    const db = makeDb();
    const result = await applyReplyToLead({ db, lead: null, channel: "sms", text: "hello", providerId: "SMx", fromNumber: "+19999999999", useAi: false });
    expect(result.classification.intent).toBe("unknown");
    expect(db.activities[0].leadId).toBeNull();
    expect(db.activities[0].title).toMatch(/no matching lead/);
  });
});
