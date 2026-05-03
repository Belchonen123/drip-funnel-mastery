import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const tracking = require("../src/emailTracking");

describe("emailTracking.isEnabled", () => {
  let prev;
  beforeEach(() => { prev = process.env.EMAIL_TRACKING_BASE_URL; });
  afterEach(() => {
    if (prev === undefined) delete process.env.EMAIL_TRACKING_BASE_URL;
    else process.env.EMAIL_TRACKING_BASE_URL = prev;
  });

  it("requires EMAIL_TRACKING_BASE_URL", () => {
    delete process.env.EMAIL_TRACKING_BASE_URL;
    expect(tracking.isEnabled()).toBe(false);
    process.env.EMAIL_TRACKING_BASE_URL = "https://test.com";
    expect(tracking.isEnabled()).toBe(true);
  });
});

describe("injectOpenPixel", () => {
  let prev;
  beforeEach(() => { prev = process.env.EMAIL_TRACKING_BASE_URL; process.env.EMAIL_TRACKING_BASE_URL = "https://t.example/"; });
  afterEach(() => {
    if (prev === undefined) delete process.env.EMAIL_TRACKING_BASE_URL;
    else process.env.EMAIL_TRACKING_BASE_URL = prev;
  });

  it("appends pixel before </body>", () => {
    const out = tracking.injectOpenPixel("<html><body><p>Hi</p></body></html>", "act_1");
    expect(out).toMatch(/<img[^>]*src="https:\/\/t\.example\/api\/track\/open\/act_1"[^>]*><\/body>/);
  });

  it("appends to end when no </body>", () => {
    const out = tracking.injectOpenPixel("<p>Hi</p>", "act_1");
    expect(out).toMatch(/<p>Hi<\/p><img/);
  });

  it("is a no-op when disabled", () => {
    delete process.env.EMAIL_TRACKING_BASE_URL;
    const out = tracking.injectOpenPixel("<p>Hi</p>", "act_1");
    expect(out).toBe("<p>Hi</p>");
  });
});

describe("wrapLinks", () => {
  let prev;
  beforeEach(() => { prev = process.env.EMAIL_TRACKING_BASE_URL; process.env.EMAIL_TRACKING_BASE_URL = "https://t.example"; });
  afterEach(() => {
    if (prev === undefined) delete process.env.EMAIL_TRACKING_BASE_URL;
    else process.env.EMAIL_TRACKING_BASE_URL = prev;
  });

  it("rewrites http(s) links through the tracker", () => {
    const html = '<a href="https://acme.com/x">Click</a>';
    const out = tracking.wrapLinks(html, "act_1");
    expect(out).toContain("https://t.example/api/track/click/act_1?to=https%3A%2F%2Facme.com%2Fx");
  });

  it("leaves mailto/tel/anchors alone", () => {
    expect(tracking.wrapLinks('<a href="mailto:x@y.com">x</a>', "act_1")).toContain('href="mailto:x@y.com"');
    expect(tracking.wrapLinks('<a href="tel:+15551234567">x</a>', "act_1")).toContain('href="tel:+15551234567"');
    expect(tracking.wrapLinks('<a href="#section">x</a>', "act_1")).toContain('href="#section"');
  });

  it("skips links that already point through the tracker (idempotent)", () => {
    const html = '<a href="https://t.example/api/track/click/act_1?to=https%3A%2F%2Fx.com">x</a>';
    expect(tracking.wrapLinks(html, "act_1")).toBe(html);
  });

  it("skips unsubscribe links", () => {
    const html = '<a rel="unsubscribe" href="https://acme.com/u">Unsub</a>';
    expect(tracking.wrapLinks(html, "act_1")).toBe(html);
  });

  it("is a no-op when disabled", () => {
    delete process.env.EMAIL_TRACKING_BASE_URL;
    expect(tracking.wrapLinks('<a href="https://x.com">x</a>', "act_1")).toBe('<a href="https://x.com">x</a>');
  });
});

describe("recordOpen / recordClick", () => {
  it("records an open and stamps timestamps", () => {
    const db = { activities: [{ id: "a1" }] };
    const a = tracking.recordOpen(db, "a1");
    expect(a.openCount).toBe(1);
    expect(a.openedAt).toBeTruthy();
    tracking.recordOpen(db, "a1");
    expect(db.activities[0].openCount).toBe(2);
  });

  it("returns null for unknown activity", () => {
    expect(tracking.recordOpen({ activities: [] }, "missing")).toBeNull();
  });

  it("records a click and returns the validated URL", () => {
    const db = { activities: [{ id: "a1" }] };
    const r = tracking.recordClick(db, "a1", "https://acme.com/x");
    expect(r.url).toBe("https://acme.com/x");
    expect(db.activities[0].clickCount).toBe(1);
    expect(db.activities[0].lastClickedUrl).toBe("https://acme.com/x");
  });

  it("rejects non-http(s) targets (open-redirect protection)", () => {
    const db = { activities: [{ id: "a1" }] };
    const r = tracking.recordClick(db, "a1", "javascript:alert(1)");
    expect(r.url).toBeNull();
    expect(db.activities[0].clickCount).toBeUndefined();
  });
});
