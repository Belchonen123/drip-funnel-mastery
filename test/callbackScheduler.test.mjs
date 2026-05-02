import { describe, it, expect } from "vitest";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { scheduleCallbackFromExtraction, isUsable } = require("../src/callbackScheduler");

function makeDb() {
  return {
    campaigns: [{ id: "c1", name: "Test" }],
    leads: [{ id: "L", phone: "+15551234567", optedOut: false }],
    activities: [
      { id: "out1", leadId: "L", campaignId: "c1", channel: "sms", status: "sent", createdAt: "2026-01-01T10:00:00Z" }
    ]
  };
}

const futureIso = (minutesFromNow) => new Date(Date.now() + minutesFromNow * 60 * 1000).toISOString();

describe("isUsable", () => {
  it("rejects far-past times", () => {
    expect(isUsable(new Date(Date.now() - 60 * 60 * 1000))).toBe(false);
  });
  it("accepts near-future times", () => {
    expect(isUsable(new Date(Date.now() + 60 * 60 * 1000))).toBe(true);
  });
  it("rejects times >60 days out (likely hallucinations)", () => {
    expect(isUsable(new Date(Date.now() + 90 * 24 * 60 * 60 * 1000))).toBe(false);
  });
});

describe("scheduleCallbackFromExtraction", () => {
  it("queues a call activity with the requested dueAt", () => {
    const db = makeDb();
    const when = futureIso(120);
    const r = scheduleCallbackFromExtraction(db, db.leads[0], {
      requestedCallback: { whenIso: when, source: "Tuesday at 3pm" }
    });
    expect(r.queued).toBe(true);
    const queued = db.activities.find((a) => a.id === r.activityId);
    expect(queued.channel).toBe("call");
    expect(queued.status).toBe("queued");
    expect(queued.provider).toBe("callback");
    expect(queued.dueAt).toBe(when);
    expect(queued.campaignId).toBe("c1");
    expect(db.leads[0].nextAction).toMatch(/Callback queued/);
  });

  it("skips when no requestedCallback present", () => {
    const r = scheduleCallbackFromExtraction(makeDb(), { id: "L", phone: "+1..." }, { fields: {} });
    expect(r.queued).toBe(false);
    expect(r.reason).toMatch(/no requestedCallback/);
  });

  it("skips opted-out leads", () => {
    const db = makeDb();
    db.leads[0].optedOut = true;
    const r = scheduleCallbackFromExtraction(db, db.leads[0], {
      requestedCallback: { whenIso: futureIso(120), source: "x" }
    });
    expect(r.queued).toBe(false);
    expect(r.reason).toMatch(/opted out/);
  });

  it("skips leads without a phone number", () => {
    const db = makeDb();
    db.leads[0].phone = "";
    const r = scheduleCallbackFromExtraction(db, db.leads[0], {
      requestedCallback: { whenIso: futureIso(120), source: "x" }
    });
    expect(r.queued).toBe(false);
    expect(r.reason).toMatch(/no phone/);
  });

  it("skips times outside the acceptable window", () => {
    const db = makeDb();
    const r = scheduleCallbackFromExtraction(db, db.leads[0], {
      requestedCallback: { whenIso: "2020-01-01T00:00:00Z", source: "x" }
    });
    expect(r.queued).toBe(false);
    expect(r.reason).toMatch(/outside acceptable window/);
  });

  it("rejects bad ISO strings", () => {
    const r = scheduleCallbackFromExtraction(makeDb(), { id: "L", phone: "+1...", optedOut: false }, {
      requestedCallback: { whenIso: "not a date", source: "x" }
    });
    expect(r.queued).toBe(false);
    expect(r.reason).toMatch(/invalid ISO/);
  });

  it("de-dupes a second callback within 30 minutes of the first", () => {
    const db = makeDb();
    const when = futureIso(120);
    const a = scheduleCallbackFromExtraction(db, db.leads[0], { requestedCallback: { whenIso: when, source: "first" } });
    expect(a.queued).toBe(true);
    const b = scheduleCallbackFromExtraction(db, db.leads[0], {
      requestedCallback: { whenIso: futureIso(120 + 10), source: "second nearby" }
    });
    expect(b.queued).toBe(false);
    expect(b.reason).toMatch(/duplicate/);
    expect(b.activityId).toBe(a.activityId);
  });
});
