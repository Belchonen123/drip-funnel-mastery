import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { isEnabled, generateFromUrl, normalizeHttpUrl } = require("../src/urlCampaignGenerator");

describe("urlCampaignGenerator.isEnabled", () => {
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

describe("generateFromUrl - input validation", () => {
  let prev;
  beforeEach(() => { prev = process.env.ANTHROPIC_API_KEY; });
  afterEach(() => {
    if (prev === undefined) delete process.env.ANTHROPIC_API_KEY;
    else process.env.ANTHROPIC_API_KEY = prev;
  });

  it("rejects without API key", async () => {
    delete process.env.ANTHROPIC_API_KEY;
    await expect(generateFromUrl({ url: "https://example.com" })).rejects.toThrow(/ANTHROPIC_API_KEY/);
  });

  it("rejects empty url", async () => {
    process.env.ANTHROPIC_API_KEY = "k";
    await expect(generateFromUrl({ url: "" })).rejects.toThrow(/url is required/);
  });

  it("rejects invalid url", async () => {
    process.env.ANTHROPIC_API_KEY = "k";
    await expect(generateFromUrl({ url: "not a url" })).rejects.toThrow(/Invalid URL/);
  });

  it("rejects non-http(s) protocols", async () => {
    process.env.ANTHROPIC_API_KEY = "k";
    await expect(generateFromUrl({ url: "ftp://x.com" })).rejects.toThrow(/http\(s\)/);
  });
});

describe("normalizeHttpUrl", () => {
  it("adds https to bare domains and paths", () => {
    expect(normalizeHttpUrl("example.com/offer")).toBe("https://example.com/offer");
  });

  it("keeps explicit http and https URLs", () => {
    expect(normalizeHttpUrl("http://example.com")).toBe("http://example.com");
    expect(normalizeHttpUrl("https://example.com")).toBe("https://example.com");
  });
});
