import { describe, it, expect, beforeEach, afterEach } from "vitest";
import http from "node:http";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const handler = require("../server");

function listen() {
  return new Promise((resolve) => {
    const server = http.createServer(handler);
    server.listen(0, () => resolve(server));
  });
}

function request(server, { method = "GET", path = "/", headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const { port } = server.address();
    const req = http.request({ host: "127.0.0.1", port, method, path, headers }, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString("utf8") }));
    });
    req.on("error", reject);
    if (body) req.write(body);
    req.end();
  });
}

describe("API auth gate", () => {
  let server;
  let prevToken;

  beforeEach(async () => {
    prevToken = process.env.API_AUTH_TOKEN;
    process.env.API_AUTH_TOKEN = "secret-token";
    server = await listen();
  });

  afterEach(() => {
    if (prevToken === undefined) delete process.env.API_AUTH_TOKEN;
    else process.env.API_AUTH_TOKEN = prevToken;
    server.close();
  });

  it("rejects unauthenticated requests to protected endpoints", async () => {
    const res = await request(server, { path: "/api/settings" });
    expect(res.status).toBe(401);
  });

  it("accepts a valid bearer token", async () => {
    const res = await request(server, { path: "/api/settings", headers: { authorization: "Bearer secret-token" } });
    expect(res.status).toBe(200);
  });

  it("allows /api/health without auth", async () => {
    const res = await request(server, { path: "/api/health" });
    expect(res.status).toBe(200);
  });
});

describe("Console sign-in", () => {
  let server;
  let prevToken;

  beforeEach(async () => {
    prevToken = process.env.API_AUTH_TOKEN;
    process.env.API_AUTH_TOKEN = "secret-token";
    server = await listen();
  });

  afterEach(() => {
    if (prevToken === undefined) delete process.env.API_AUTH_TOKEN;
    else process.env.API_AUTH_TOKEN = prevToken;
    server.close();
  });

  async function signIn(token = "secret-token") {
    return request(server, {
      method: "POST",
      path: "/api/auth/login",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token })
    });
  }

  function cookieFrom(res) {
    const raw = [].concat(res.headers["set-cookie"] || [])[0] || "";
    return raw.split(";")[0];
  }

  it("redirects a signed-out visitor from the console to /login", async () => {
    const res = await request(server, { path: "/" });
    expect(res.status).toBe(302);
    expect(res.headers.location).toBe("/login");
  });

  it("does not serve console scripts to a signed-out visitor", async () => {
    const res = await request(server, { path: "/app.js" });
    expect(res.status).toBe(302);
    expect(res.body).not.toContain("function");
  });

  it("serves the sign-in page to anyone", async () => {
    const res = await request(server, { path: "/login" });
    expect(res.status).toBe(200);
    expect(res.body).toContain("Sign in");
  });

  it("rejects a wrong sign-in key and sets no cookie", async () => {
    const res = await signIn("wrong");
    expect(res.status).toBe(401);
    expect(res.headers["set-cookie"]).toBeUndefined();
  });

  it("signs in with the right key and opens the console and API", async () => {
    const login = await signIn();
    expect(login.status).toBe(200);
    const setCookie = [].concat(login.headers["set-cookie"])[0];
    expect(setCookie).toMatch(/HttpOnly/);
    expect(setCookie).toMatch(/SameSite=Strict/);
    expect(setCookie).not.toContain("secret-token");
    const cookie = cookieFrom(login);
    const page = await request(server, { path: "/", headers: { cookie } });
    expect(page.status).toBe(200);
    const api = await request(server, { path: "/api/settings", headers: { cookie } });
    expect(api.status).toBe(200);
  });

  it("rejects a forged session cookie", async () => {
    const res = await request(server, { path: "/api/settings", headers: { cookie: "dfm_session=abc123" } });
    expect(res.status).toBe(401);
  });

  it("keeps the live event stream and AI preview behind sign-in", async () => {
    const events = await request(server, { path: "/api/events" });
    expect(events.status).toBe(401);
    const preview = await request(server, {
      method: "POST",
      path: "/api/campaigns/preview",
      headers: { "content-type": "application/json" },
      body: "{}"
    });
    expect(preview.status).toBe(401);
  });

  it("signs out by clearing the cookie", async () => {
    const res = await request(server, { method: "POST", path: "/api/auth/logout" });
    expect(res.status).toBe(200);
    expect([].concat(res.headers["set-cookie"])[0]).toMatch(/Max-Age=0/);
  });
});

describe("Retell webhook signature", () => {
  let server;
  let prevSecret;

  beforeEach(async () => {
    prevSecret = process.env.RETELL_WEBHOOK_SECRET;
    process.env.RETELL_WEBHOOK_SECRET = "shh";
    server = await listen();
  });

  afterEach(() => {
    if (prevSecret === undefined) delete process.env.RETELL_WEBHOOK_SECRET;
    else process.env.RETELL_WEBHOOK_SECRET = prevSecret;
    server.close();
  });

  it("rejects webhook calls without a valid signature", async () => {
    const res = await request(server, {
      method: "POST",
      path: "/api/retell-webhook",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ call_id: "x" })
    });
    expect(res.status).toBe(401);
  });
});
