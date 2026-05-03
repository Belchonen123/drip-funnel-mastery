import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { isEnabled, draftReplies, ANGLES } = require("../src/replyDrafter");

describe("replyDrafter.isEnabled", () => {
  let prev;
  beforeEach(() => { prev = process.env.ANTHROPIC_API_KEY; });
  afterEach(() => {
    if (prev === undefined) delete process.env.ANTHROPIC_API_KEY;
    else process.env.ANTHROPIC_API_KEY = prev;
  });

  it("requires ANTHROPIC_API_KEY", () => {
    delete process.env.ANTHROPIC_API_KEY;
    expect(isEnabled()).toBe(false);
    process.env.ANTHROPIC_API_KEY = "k";
    expect(isEnabled()).toBe(true);
  });
});

describe("replyDrafter.draftReplies - input validation", () => {
  let prev;
  beforeEach(() => { prev = process.env.ANTHROPIC_API_KEY; });
  afterEach(() => {
    if (prev === undefined) delete process.env.ANTHROPIC_API_KEY;
    else process.env.ANTHROPIC_API_KEY = prev;
  });

  it("returns ok:false when no API key", async () => {
    delete process.env.ANTHROPIC_API_KEY;
    const r = await draftReplies({ db: {}, lead: { id: "L" }, channel: "sms" });
    expect(r.ok).toBe(false);
    expect(r.reason).toMatch(/ANTHROPIC_API_KEY/);
  });

  it("returns ok:false when lead missing", async () => {
    process.env.ANTHROPIC_API_KEY = "k";
    const r = await draftReplies({ db: {}, lead: null, channel: "sms" });
    expect(r.ok).toBe(false);
    expect(r.reason).toBe("no lead");
  });

  it("returns ok:false for unsupported channel", async () => {
    process.env.ANTHROPIC_API_KEY = "k";
    const r = await draftReplies({ db: {}, lead: { id: "L" }, channel: "smoke-signal" });
    expect(r.ok).toBe(false);
    expect(r.reason).toMatch(/sms or email/);
  });
});

describe("ANGLES", () => {
  it("exposes the three drafting angles", () => {
    expect(ANGLES.map((a) => a.id).sort()).toEqual(["direct", "discovery", "warm"]);
  });
});
