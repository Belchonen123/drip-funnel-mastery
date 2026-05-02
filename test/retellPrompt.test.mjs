import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { updateRetellAgentPrompt } = require("../src/providerClients");

describe("updateRetellAgentPrompt", () => {
  let prevKey;
  beforeEach(() => { prevKey = process.env.RETELL_API_KEY; });
  afterEach(() => {
    if (prevKey === undefined) delete process.env.RETELL_API_KEY;
    else process.env.RETELL_API_KEY = prevKey;
  });

  it("short-circuits when RETELL_API_KEY is missing", async () => {
    delete process.env.RETELL_API_KEY;
    const r = await updateRetellAgentPrompt("agent_1", "hello");
    expect(r.ok).toBe(false);
    expect(r.detail).toMatch(/RETELL_API_KEY/);
  });

  it("rejects empty agentId or prompt", async () => {
    process.env.RETELL_API_KEY = "test_key";
    expect((await updateRetellAgentPrompt("", "hi")).ok).toBe(false);
    expect((await updateRetellAgentPrompt("agent_1", "")).ok).toBe(false);
  });
});
