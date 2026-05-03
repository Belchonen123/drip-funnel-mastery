import { describe, it, expect } from "vitest";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { buildInbox, URGENCY, HOT_AGING_HOURS } = require("../src/inbox");

const hoursAgo = (h) => new Date(Date.now() - h * 60 * 60 * 1000).toISOString();
const minsFromNow = (m) => new Date(Date.now() + m * 60 * 1000).toISOString();

describe("buildInbox", () => {
  it("returns empty for an empty db", () => {
    expect(buildInbox({ leads: [], activities: [] })).toEqual([]);
  });

  it("surfaces an interested-but-no-followup lead", () => {
    const db = {
      leads: [{ id: "L", name: "Ada", company: "Acme", replySentiment: "interested", repliedAt: hoursAgo(2) }],
      activities: []
    };
    const items = buildInbox(db);
    expect(items.find((i) => i.kind === "interested")).toBeTruthy();
  });

  it("does NOT surface interested when human follow-up exists", () => {
    const repliedAt = hoursAgo(2);
    const db = {
      leads: [{ id: "L", name: "Ada", replySentiment: "interested", repliedAt }],
      activities: [
        { id: "out", leadId: "L", channel: "sms", status: "sent", provider: "twilio", createdAt: hoursAgo(1) }
      ]
    };
    expect(buildInbox(db).find((i) => i.kind === "interested")).toBeFalsy();
  });

  it("excludes opted-out leads", () => {
    const db = {
      leads: [{ id: "L", name: "Ada", optedOut: true, replySentiment: "interested", repliedAt: hoursAgo(1) }],
      activities: []
    };
    expect(buildInbox(db).filter((i) => i.leadId === "L")).toEqual([]);
  });

  it("flags hot_aging when AI stage hot and last touch >24h ago", () => {
    const db = {
      leads: [{ id: "L", name: "Ada", aiStage: "hot", lastTouch: hoursAgo(HOT_AGING_HOURS + 5) }],
      activities: []
    };
    expect(buildInbox(db).find((i) => i.kind === "hot_aging")).toBeTruthy();
  });

  it("does NOT flag hot_aging when last touch is recent", () => {
    const db = {
      leads: [{ id: "L", name: "Ada", aiStage: "hot", lastTouch: hoursAgo(2) }],
      activities: []
    };
    expect(buildInbox(db).find((i) => i.kind === "hot_aging")).toBeFalsy();
  });

  it("flags ai_handoff when responder log says handoff", () => {
    const db = {
      leads: [{ id: "L", name: "Ada" }],
      activities: [
        { id: "log", leadId: "L", provider: "ai_responder_log", title: "AI responder: handoff",
          body: "asked for pricing", createdAt: hoursAgo(1) }
      ]
    };
    expect(buildInbox(db).find((i) => i.kind === "ai_handoff")).toBeTruthy();
  });

  it("flags callback_due in next hour", () => {
    const db = {
      leads: [{ id: "L", name: "Ada", phone: "+1..." }],
      activities: [
        { id: "cb", leadId: "L", provider: "callback", channel: "call", status: "queued", dueAt: minsFromNow(30), createdAt: hoursAgo(2) }
      ]
    };
    expect(buildInbox(db).find((i) => i.kind === "callback_due")).toBeTruthy();
  });

  it("does NOT flag callback if it's >60 min away", () => {
    const db = {
      leads: [{ id: "L", phone: "+1..." }],
      activities: [
        { id: "cb", leadId: "L", provider: "callback", status: "queued", dueAt: minsFromNow(120) }
      ]
    };
    expect(buildInbox(db).find((i) => i.kind === "callback_due")).toBeFalsy();
  });

  it("sorts by urgency desc", () => {
    const db = {
      leads: [
        { id: "A", aiStage: "hot", lastTouch: hoursAgo(48) },                                  // hot_aging (60)
        { id: "B", replySentiment: "interested", repliedAt: hoursAgo(1) }                      // interested (80)
      ],
      activities: [
        { id: "log", leadId: "C", provider: "ai_responder_log", title: "AI responder: handoff", createdAt: hoursAgo(1) }
      ]
    };
    // Add lead C so the handoff has a corresponding lead.
    db.leads.push({ id: "C" });
    const items = buildInbox(db);
    expect(items[0].kind).toBe("ai_handoff");
    expect(items[1].kind).toBe("interested");
  });
});
