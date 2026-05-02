import { describe, it, expect, beforeEach } from "vitest";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);

// Re-require fresh module each test so registrations don't leak
function fresh() {
  delete require.cache[require.resolve("../src/router")];
  return require("../src/router");
}

describe("router", () => {
  let router;
  beforeEach(() => { router = fresh(); });

  it("dispatches a literal-path route", async () => {
    let hit = false;
    router.register("GET", "/api/health", () => { hit = true; });
    const ran = await router.dispatch({ method: "GET" }, {}, { pathname: "/api/health" });
    expect(ran).toBe(true);
    expect(hit).toBe(true);
  });

  it("returns false when no route matches", async () => {
    router.register("GET", "/api/health", () => {});
    expect(await router.dispatch({ method: "POST" }, {}, { pathname: "/api/health" })).toBe(false);
    expect(await router.dispatch({ method: "GET" }, {}, { pathname: "/api/missing" })).toBe(false);
  });

  it("dispatches a regex-pattern route and passes match groups", async () => {
    let captured;
    router.register("DELETE", /^\/api\/widgets\/([^/]+)$/, (_req, _res, _url, match) => {
      captured = match;
    });
    const ran = await router.dispatch({ method: "DELETE" }, {}, { pathname: "/api/widgets/abc123" });
    expect(ran).toBe(true);
    expect(captured[1]).toBe("abc123");
  });

  it("first matching pattern wins", async () => {
    const order = [];
    router.register("GET", /^\/api\/x/, () => order.push("first"));
    router.register("GET", /^\/api\/x.+$/, () => order.push("second"));
    await router.dispatch({ method: "GET" }, {}, { pathname: "/api/x/y" });
    expect(order).toEqual(["first"]);
  });

  it("listRoutes includes total count", () => {
    router.register("GET", "/a", () => {});
    router.register("POST", /^\/b/, () => {});
    expect(router.listRoutes().total).toBe(2);
  });
});
