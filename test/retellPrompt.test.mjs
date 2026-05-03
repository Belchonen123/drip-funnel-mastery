import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { buildGeneratedCallerPrompt, isRetellLlmAgent, retellEngineType, updateRetellAgentPrompt } = require("../src/providerClients");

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

describe("generated Retell caller prompt", () => {
  it("forces the generated call script to be the source of truth", () => {
    const prompt = buildGeneratedCallerPrompt();
    expect(prompt).toContain("{{call_script}}");
    expect(prompt).toContain("source of truth");
    expect(prompt).toContain("Do not use any old Retell dashboard script");
    expect(prompt).toContain("1 or 2 short sentences");
    expect(prompt).toContain("If the lead interrupts, stop immediately");
  });

  it("detects LLM-backed vs conversation-flow agents", () => {
    expect(isRetellLlmAgent({ response_engine: { type: "retell-llm", llm_id: "llm_1" } })).toBe(true);
    expect(isRetellLlmAgent({ response_engine: { type: "conversation-flow", conversation_flow_id: "flow_1" } })).toBe(false);
    expect(retellEngineType({ response_engine: { type: "conversation-flow" } })).toBe("conversation-flow");
  });
});
