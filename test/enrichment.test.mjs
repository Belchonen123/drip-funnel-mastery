import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const enrichment = require("../src/enrichment");

describe("enrichment.isEnabled", () => {
  let prev;
  beforeEach(() => { prev = process.env.CLEARBIT_API_KEY; });
  afterEach(() => {
    if (prev === undefined) delete process.env.CLEARBIT_API_KEY;
    else process.env.CLEARBIT_API_KEY = prev;
  });

  it("is false when no key is set", () => {
    delete process.env.CLEARBIT_API_KEY;
    expect(enrichment.isEnabled()).toBe(false);
  });

  it("is true when a key is set", () => {
    process.env.CLEARBIT_API_KEY = "test_key";
    expect(enrichment.isEnabled()).toBe(true);
  });
});

describe("enrichment.enrichLeads", () => {
  let prev;
  beforeEach(() => { prev = process.env.CLEARBIT_API_KEY; delete process.env.CLEARBIT_API_KEY; });
  afterEach(() => { if (prev !== undefined) process.env.CLEARBIT_API_KEY = prev; });

  it("is a no-op when disabled", async () => {
    const leads = [{ email: "a@x.com" }];
    const result = await enrichment.enrichLeads(leads);
    expect(result.enabled).toBe(false);
    expect(result.enriched).toBe(0);
    expect(leads[0].company).toBeUndefined();
  });

  it("returns gracefully on empty input", async () => {
    const result = await enrichment.enrichLeads([]);
    expect(result.enriched).toBe(0);
  });
});
