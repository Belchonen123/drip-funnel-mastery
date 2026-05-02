import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const ai = require("../src/aiEnrichment");

describe("aiEnrichment.isEnabled", () => {
  let prevFlag, prevKey;
  beforeEach(() => {
    prevFlag = process.env.AI_WEB_ENRICHMENT;
    prevKey = process.env.ANTHROPIC_API_KEY;
  });
  afterEach(() => {
    if (prevFlag === undefined) delete process.env.AI_WEB_ENRICHMENT; else process.env.AI_WEB_ENRICHMENT = prevFlag;
    if (prevKey === undefined) delete process.env.ANTHROPIC_API_KEY; else process.env.ANTHROPIC_API_KEY = prevKey;
  });

  it("requires both flag and key", () => {
    delete process.env.AI_WEB_ENRICHMENT; delete process.env.ANTHROPIC_API_KEY;
    expect(ai.isEnabled()).toBe(false);
    process.env.AI_WEB_ENRICHMENT = "1";
    expect(ai.isEnabled()).toBe(false);
    process.env.ANTHROPIC_API_KEY = "k";
    expect(ai.isEnabled()).toBe(true);
  });
});

describe("aiEnrichment.isFresh", () => {
  it("treats lastEnrichmentAt within STALE_DAYS as fresh", () => {
    const recent = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000).toISOString();
    expect(ai.isFresh({ lastEnrichmentAt: recent })).toBe(true);
  });

  it("treats lastEnrichmentAt older than STALE_DAYS as stale", () => {
    const old = new Date(Date.now() - 60 * 24 * 60 * 60 * 1000).toISOString();
    expect(ai.isFresh({ lastEnrichmentAt: old })).toBe(false);
  });

  it("treats no timestamp as stale", () => {
    expect(ai.isFresh({})).toBe(false);
    expect(ai.isFresh(null)).toBe(false);
  });
});

describe("aiEnrichment.enrichByWebSearch", () => {
  let prevFlag, prevKey;
  beforeEach(() => {
    prevFlag = process.env.AI_WEB_ENRICHMENT;
    prevKey = process.env.ANTHROPIC_API_KEY;
  });
  afterEach(() => {
    if (prevFlag === undefined) delete process.env.AI_WEB_ENRICHMENT; else process.env.AI_WEB_ENRICHMENT = prevFlag;
    if (prevKey === undefined) delete process.env.ANTHROPIC_API_KEY; else process.env.ANTHROPIC_API_KEY = prevKey;
  });

  it("returns {} when disabled", async () => {
    delete process.env.AI_WEB_ENRICHMENT;
    expect(await ai.enrichByWebSearch({ name: "Ada", company: "Acme" })).toEqual({});
  });

  it("returns {} when lead has no name+company AND no email", async () => {
    process.env.AI_WEB_ENRICHMENT = "1";
    process.env.ANTHROPIC_API_KEY = "k";
    expect(await ai.enrichByWebSearch({})).toEqual({});
    expect(await ai.enrichByWebSearch({ name: "Ada" })).toEqual({}); // missing company AND email
  });
});

describe("aiEnrichment.enrichLeadsWeb", () => {
  let prevFlag, prevKey;
  beforeEach(() => {
    prevFlag = process.env.AI_WEB_ENRICHMENT;
    prevKey = process.env.ANTHROPIC_API_KEY;
  });
  afterEach(() => {
    if (prevFlag === undefined) delete process.env.AI_WEB_ENRICHMENT; else process.env.AI_WEB_ENRICHMENT = prevFlag;
    if (prevKey === undefined) delete process.env.ANTHROPIC_API_KEY; else process.env.ANTHROPIC_API_KEY = prevKey;
  });

  it("is a no-op when disabled", async () => {
    delete process.env.AI_WEB_ENRICHMENT;
    const r = await ai.enrichLeadsWeb([{ name: "Ada", company: "Acme" }]);
    expect(r.enabled).toBe(false);
    expect(r.enriched).toBe(0);
  });

  it("returns gracefully on empty array", async () => {
    process.env.AI_WEB_ENRICHMENT = "1";
    process.env.ANTHROPIC_API_KEY = "k";
    expect(await ai.enrichLeadsWeb([])).toEqual({ enabled: true, enriched: 0, attempted: 0 });
  });
});
