import { describe, it, expect } from "vitest";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { parseInReplyToIds, matchOutboundActivity, attribute } = require("../src/replyAttribution");

describe("parseInReplyToIds", () => {
  it("extracts IDs from a raw header block", () => {
    const headers = [
      "Subject: Re: Demo",
      "In-Reply-To: <abc123@resend.dev>",
      "References: <abc123@resend.dev> <xyz789@resend.dev>"
    ].join("\n");
    expect(parseInReplyToIds(headers).sort()).toEqual(["abc123@resend.dev", "xyz789@resend.dev"]);
  });

  it("handles object-shaped headers", () => {
    const headers = {
      "In-Reply-To": "<abc123@resend.dev>",
      "References": "<abc123@resend.dev>"
    };
    expect(parseInReplyToIds(headers)).toEqual(["abc123@resend.dev"]);
  });

  it("returns [] when neither header is present", () => {
    expect(parseInReplyToIds({ Subject: "Hi" })).toEqual([]);
    expect(parseInReplyToIds(null)).toEqual([]);
  });
});

describe("matchOutboundActivity", () => {
  const db = {
    activities: [
      { id: "out1", leadId: "L", channel: "email", status: "sent", providerId: "abc123" },
      { id: "out2", leadId: "L", channel: "email", status: "sent", providerId: "xyz789" },
      { id: "out3", leadId: "L", channel: "sms",   status: "sent", providerId: "SM_ignore" },
      { id: "outOther", leadId: "OTHER", channel: "email", status: "sent", providerId: "abc123" }
    ]
  };

  it("matches an exact local-part to providerId", () => {
    expect(matchOutboundActivity(db, "L", ["abc123@resend.dev"])).toBe("out1");
  });

  it("matches the second referenced ID when the first doesn't match", () => {
    expect(matchOutboundActivity(db, "L", ["does-not-exist@x", "xyz789@resend.dev"])).toBe("out2");
  });

  it("scopes to the right lead (does not return outOther)", () => {
    // The other activity has the same providerId on a different lead - shouldn't match here.
    expect(matchOutboundActivity(db, "L", ["abc123@resend.dev"])).toBe("out1");
    expect(matchOutboundActivity(db, "OTHER", ["abc123@resend.dev"])).toBe("outOther");
  });

  it("returns null on no match", () => {
    expect(matchOutboundActivity(db, "L", ["nope@x"])).toBeNull();
    expect(matchOutboundActivity(db, "L", [])).toBeNull();
  });
});

describe("attribute (combined)", () => {
  it("returns the matched activity id and parsed IDs", () => {
    const db = { activities: [{ id: "out1", leadId: "L", channel: "email", status: "sent", providerId: "abc123" }] };
    const r = attribute(db, "L", { "In-Reply-To": "<abc123@resend.dev>" });
    expect(r.matchedActivityId).toBe("out1");
    expect(r.ids).toContain("abc123@resend.dev");
  });
});
