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
      res.on("end", () => resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString("utf8") }));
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
