import { describe, it, expect } from "vitest";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { computeLeadScore, rescoreAll } = require("../src/scoring");

describe("computeLeadScore", () => {
  it("opted-out leads score 0", () => {
    expect(computeLeadScore({ id: "a", optedOut: true }, [])).toBe(0);
  });

  it("baseline ~50 with no activity", () => {
    expect(computeLeadScore({ id: "a" }, [])).toBeGreaterThanOrEqual(50);
  });

  it("interested reply lifts the score above baseline", () => {
    const base = computeLeadScore({ id: "a" }, []);
    const lifted = computeLeadScore({ id: "a", replySentiment: "interested" }, [
      { leadId: "a", channel: "sms", status: "received" }
    ]);
    expect(lifted).toBeGreaterThan(base);
  });

  it("never exceeds 100 or goes below 0", () => {
    const stacked = Array.from({ length: 100 }, () => ({ leadId: "a", channel: "email", status: "received" }));
    expect(computeLeadScore({ id: "a", replySentiment: "interested" }, stacked)).toBeLessThanOrEqual(100);
    const failed = Array.from({ length: 100 }, () => ({ leadId: "a", channel: "email", status: "failed_permanent" }));
    expect(computeLeadScore({ id: "a" }, failed)).toBeGreaterThanOrEqual(0);
  });
});

describe("rescoreAll", () => {
  it("writes a score onto every lead", () => {
    const db = {
      leads: [{ id: "a" }, { id: "b", optedOut: true }],
      activities: [{ leadId: "a", status: "received", channel: "sms" }]
    };
    rescoreAll(db);
    expect(db.leads[0].score).toBeGreaterThan(50);
    expect(db.leads[1].score).toBe(0);
  });
});
