import { describe, it, expect, beforeEach, afterEach } from "vitest";
import http from "node:http";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const sse = require("../src/events");

function listen() {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      if (req.url === "/sse") return sse.attach(res, req);
      res.writeHead(404); res.end();
    });
    server.listen(0, () => resolve(server));
  });
}

describe("SSE bus", () => {
  let server;
  beforeEach(async () => { server = await listen(); });
  afterEach(() => server.close());

  it("opens an event-stream and broadcasts a frame to subscribers", async () => {
    const { port } = server.address();
    const chunks = [];
    const got = new Promise((resolve, reject) => {
      const req = http.get(`http://127.0.0.1:${port}/sse`, (res) => {
        expect(res.headers["content-type"]).toMatch(/text\/event-stream/);
        res.on("data", (c) => {
          chunks.push(c.toString("utf8"));
          if (chunks.join("").includes("event: ping")) {
            req.destroy();
            resolve();
          }
        });
        res.on("error", reject);
      });
      req.on("error", () => resolve()); // request destroy will trip this
    });

    // Wait one tick so the subscriber registers, then broadcast.
    await new Promise((r) => setTimeout(r, 30));
    expect(sse.subscriberCount()).toBeGreaterThan(0);
    sse.broadcast("ping", { hello: "world" });
    await got;
    const text = chunks.join("");
    expect(text).toContain("event: ping");
    expect(text).toContain("\"hello\":\"world\"");
  });
});
