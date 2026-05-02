import { describe, it, expect } from "vitest";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { computeAnalytics, bucketStatus } = require("../src/analytics");

describe("bucketStatus", () => {
  it("maps statuses to expected buckets", () => {
    expect(bucketStatus("sent")).toBe("delivered");
    expect(bucketStatus("started")).toBe("delivered");
    expect(bucketStatus("received")).toBe("replied");
    expect(bucketStatus("queued")).toBe("queued");
    expect(bucketStatus("paused_optout")).toBe("paused");
    expect(bucketStatus("failed_permanent")).toBe("failed");
    expect(bucketStatus("???")).toBe("other");
  });
});

describe("computeAnalytics", () => {
  const db = {
    leads: [
      { id: "l1", optedOut: true, repliedAt: "x", replySentiment: "opt_out" },
      { id: "l2", replySentiment: "interested", repliedAt: "x", stage: "Hot lead" },
      { id: "l3" }
    ],
    campaigns: [{ id: "c1", name: "A", status: "running" }],
    activities: [
      { campaignId: "c1", channel: "email", status: "sent" },
      { campaignId: "c1", channel: "email", status: "received" },
      { campaignId: "c1", channel: "sms", status: "paused_optout" },
      { campaignId: "c1", channel: "call", status: "failed_permanent" }
    ]
  };

  it("rolls up totals", () => {
    const a = computeAnalytics(db);
    expect(a.totals.leads).toBe(3);
    expect(a.totals.optedOut).toBe(1);
    expect(a.totals.hotLeads).toBe(1);
    expect(a.totals.replied).toBe(2);
    expect(a.totals.replyRate).toBeCloseTo(2 / 3);
  });

  it("buckets per channel and per campaign", () => {
    const a = computeAnalytics(db);
    expect(a.byChannel.email.delivered).toBe(1);
    expect(a.byChannel.email.replied).toBe(1);
    expect(a.byChannel.sms.paused).toBe(1);
    expect(a.byChannel.call.failed).toBe(1);
    expect(a.campaigns[0].total).toBe(4);
    expect(a.campaigns[0].delivered).toBe(1);
    expect(a.campaigns[0].replied).toBe(1);
  });
});
