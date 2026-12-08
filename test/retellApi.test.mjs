import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const {
  listRetellAgents,
  listRetellPhoneNumbers,
  createGeneratedRetellAgent,
  startAiCall
} = require("../src/providerClients");

const ENV_KEYS = [
  "RETELL_API_KEY",
  "RETELL_FROM_NUMBER",
  "RETELL_AGENT_ID",
  "RETELL_AUTO_PROMPT_UPDATE",
  "RETELL_VOICEMAIL_MESSAGE",
  "RETELL_AUTO_GENERATED_AGENTS"
];

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" }
  });
}

function installFetch(handler) {
  const calls = [];
  vi.stubGlobal("fetch", async (url, init = {}) => {
    const parsed = new URL(String(url));
    const call = {
      url: String(url),
      pathname: parsed.pathname,
      search: parsed.searchParams,
      method: init.method || "GET",
      headers: init.headers || {},
      body: init.body ? JSON.parse(String(init.body)) : undefined
    };
    calls.push(call);
    return handler(call);
  });
  return calls;
}

function assertCurrentRetellCalls(calls) {
  for (const call of calls) {
    expect(call.pathname).not.toBe("/list-agents");
    expect(call.pathname).not.toBe("/list-phone-numbers");
    expect(call.pathname).not.toBe("/v2/list-calls");
    expect(call.pathname.startsWith("/publish-agent/")).toBe(false);
    expect(call.url.includes("test_key")).toBe(false);
    expect(call.headers.authorization).toBe("Bearer test_key");
  }
}

describe("Retell list and publish calls", () => {
  const previous = new Map();

  beforeEach(() => {
    for (const key of ENV_KEYS) previous.set(key, process.env[key]);
    process.env.RETELL_API_KEY = "test_key";
    delete process.env.RETELL_FROM_NUMBER;
    delete process.env.RETELL_AUTO_PROMPT_UPDATE;
    delete process.env.RETELL_VOICEMAIL_MESSAGE;
    delete process.env.RETELL_AUTO_GENERATED_AGENTS;
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    for (const key of ENV_KEYS) {
      const value = previous.get(key);
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  it("does not call Retell when the API key is missing", async () => {
    delete process.env.RETELL_API_KEY;
    const calls = installFetch(() => {
      throw new Error("fetch should not run");
    });
    const agents = await listRetellAgents();
    const numbers = await listRetellPhoneNumbers();
    expect(agents.mode).toBe("unconfigured");
    expect(numbers.mode).toBe("unconfigured");
    expect(calls).toHaveLength(0);
  });

  it("pages POST /v2/list-phone-numbers and reads outbound_agents", async () => {
    const calls = installFetch((call) => {
      expect(call.method).toBe("POST");
      expect(call.pathname).toBe("/v2/list-phone-numbers");
      expect(call.search.get("limit")).toBe("1000");
      expect(call.body).toEqual({});
      expect(call.body.pagination_key).toBeUndefined();
      const key = call.search.get("pagination_key");
      if (!key) {
        return jsonResponse({
          has_more: true,
          pagination_key: "page-2",
          items: [{
            phone_number: "+14155550100",
            phone_number_type: "retell-twilio",
            outbound_agents: [
              { agent_id: "agent_default", weight: 1 },
              { agent_id: "agent_backup", agent_version: 3, weight: 1 }
            ]
          }]
        });
      }
      expect(key).toBe("page-2");
      return jsonResponse({
        has_more: false,
        items: [{
          phone_number: "+14155550199",
          phone_number_type: "custom",
          outbound_agent_id: "agent_legacy"
        }]
      });
    });

    const result = await listRetellPhoneNumbers();
    expect(result.mode).toBe("live");
    expect(result.numbers).toEqual([
      {
        phoneNumber: "+14155550100",
        outboundAgentId: "agent_default",
        outboundAgentIds: ["agent_default", "agent_backup"],
        type: "retell-twilio"
      },
      {
        phoneNumber: "+14155550199",
        outboundAgentId: "agent_legacy",
        outboundAgentIds: ["agent_legacy"],
        type: "custom"
      }
    ]);
    expect(calls).toHaveLength(2);
    assertCurrentRetellCalls(calls);
  });

  it("stops when a page repeats the same pagination_key", async () => {
    const calls = installFetch(() => jsonResponse({
      has_more: true,
      pagination_key: "same",
      items: [{ phone_number: "+14155550100", phone_number_type: "custom", outbound_agents: [] }]
    }));
    const result = await listRetellPhoneNumbers();
    expect(result.numbers).toHaveLength(2);
    expect(calls).toHaveLength(2);
    expect(calls[1].search.get("pagination_key")).toBe("same");
  });

  it("pages POST /v2/list-agents with a voice channel filter and reads items", async () => {
    const calls = installFetch((call) => {
      if (call.pathname === "/v2/list-phone-numbers") {
        return jsonResponse({
          has_more: false,
          items: [{
            phone_number: "+14155550100",
            phone_number_type: "retell-twilio",
            outbound_agents: [{ agent_id: "agent_beta", weight: 1 }]
          }]
        });
      }
      expect(call.pathname).toBe("/v2/list-agents");
      expect(call.method).toBe("POST");
      expect(call.search.get("limit")).toBe("1000");
      expect(call.body).toEqual({
        filter_criteria: {
          channel: { type: "string", op: "eq", value: "voice" }
        }
      });
      const key = call.search.get("pagination_key");
      if (!key) {
        return jsonResponse({
          has_more: true,
          pagination_key: "agents-2",
          items: [
            { agent_id: "agent_beta", agent_name: "Beta", channel: "voice", tags: { production: { version: 2 } } },
            {
              agent_id: "agent_alpha",
              agent_name: "Alpha",
              channel: "voice",
              version: 1,
              response_engine: { type: "retell-llm", llm_id: "llm_1" }
            },
            { agent_id: "agent_suspended", agent_name: "Suspended", channel: "voice", is_suspended: true },
            { agent_id: "agent_draft", agent_name: "Draft", channel: "voice", is_published: false, version: 9 },
            { agent_id: "agent_chat", agent_name: "Chat", channel: "chat" }
          ]
        });
      }
      expect(key).toBe("agents-2");
      return jsonResponse({
        has_more: false,
        items: [
          { agent_id: "agent_gamma", agent_name: "Gamma", channel: "voice", response_engine: { type: "conversation-flow", conversation_flow_id: "flow_1" } },
          {
            agent_id: "agent_alpha",
            agent_name: "Alpha",
            channel: "voice",
            version: 4,
            response_engine: { type: "retell-llm", llm_id: "llm_1" }
          }
        ]
      });
    });

    const result = await listRetellAgents();
    expect(result.mode).toBe("live");
    expect(result.detail).toBe("3 voice agents loaded.");
    expect(result.agents.map((agent) => agent.id)).toEqual(["agent_beta", "agent_alpha", "agent_gamma"]);
    expect(result.agents[0]).toMatchObject({
      name: "Beta",
      isPhoneDefault: true,
      status: "published - phone default",
      version: 2,
      engineType: "unknown",
      canReceiveGeneratedPrompt: false,
      generatedPromptMode: "published - phone default"
    });
    expect(result.agents[1]).toMatchObject({
      name: "Alpha",
      version: 4,
      engineType: "retell-llm",
      canReceiveGeneratedPrompt: true,
      generatedPromptMode: "direct LLM prompt sync"
    });
    expect(result.agents[2]).toMatchObject({
      name: "Gamma",
      engineType: "conversation-flow",
      canReceiveGeneratedPrompt: false,
      generatedPromptMode: "auto-generated LLM caller"
    });
    const agentCalls = calls.filter((call) => call.pathname === "/v2/list-agents");
    expect(agentCalls).toHaveLength(2);
    assertCurrentRetellCalls(calls);
  });

  it("still accepts a top-level array inside the v2 list response", async () => {
    installFetch((call) => {
      if (call.pathname === "/v2/list-phone-numbers") return jsonResponse({ has_more: false, items: [] });
      return jsonResponse([
        { agent_id: "agent_old", agent_name: "Legacy", is_published: true, version: 3, response_engine: { type: "retell-llm", llm_id: "llm_old" } },
        { agent_id: "agent_hidden", agent_name: "Hidden", is_published: false, published_version: null }
      ]);
    });
    const result = await listRetellAgents();
    expect(result.agents.map((agent) => agent.id)).toEqual(["agent_old"]);
    expect(result.agents[0].generatedPromptMode).toBe("direct LLM prompt sync");
  });

  it("returns the provider error for a failed agent list", async () => {
    const calls = installFetch((call) => {
      if (call.pathname === "/v2/list-phone-numbers") return jsonResponse({ has_more: false, items: [] });
      return jsonResponse({ status: "error", message: "API key is missing or invalid." }, 401);
    });
    const result = await listRetellAgents();
    expect(result.mode).toBe("error");
    expect(result.agents).toEqual([]);
    expect(result.detail).toMatch(/invalid/);
    expect(calls.some((call) => call.pathname === "/list-agents")).toBe(false);
  });

  it("publishes a generated agent with POST /publish-agent-version and the draft version", async () => {
    const calls = installFetch((call) => {
      if (call.method === "GET" && call.pathname === "/get-agent/base_1") {
        return jsonResponse({
          agent_id: "base_1",
          voice_id: "voice_1",
          response_engine: { type: "conversation-flow", conversation_flow_id: "flow_1" }
        });
      }
      if (call.pathname === "/create-retell-llm") return jsonResponse({ llm_id: "llm_9" });
      if (call.pathname === "/create-agent") return jsonResponse({ agent_id: "agent_new" });
      if (call.method === "GET" && call.pathname === "/get-agent/agent_new") {
        return jsonResponse({ agent_id: "agent_new", version: 2 });
      }
      if (call.pathname === "/publish-agent-version/agent_new") {
        return jsonResponse({});
      }
      throw new Error(`unexpected ${call.method} ${call.pathname}`);
    });

    const result = await createGeneratedRetellAgent("base_1", { name: "Launch" });
    expect(result.ok).toBe(true);
    expect(result.agentId).toBe("agent_new");
    const publish = calls.find((call) => call.pathname.startsWith("/publish-agent"));
    expect(publish.pathname).toBe("/publish-agent-version/agent_new");
    expect(publish.method).toBe("POST");
    expect(publish.body).toEqual({ version: 2 });
    assertCurrentRetellCalls(calls);
  });

  it("sends voicemail_option on v2 create-phone-call", async () => {
    process.env.RETELL_FROM_NUMBER = "+14155550100";
    process.env.RETELL_AUTO_PROMPT_UPDATE = "0";
    const calls = installFetch((call) => {
      expect(call.pathname).toBe("/v2/create-phone-call");
      return jsonResponse({ call_id: "call_1", agent_id: "agent_base" });
    });
    const result = await startAiCall({
      lead: { name: "Ada", company: "Acme", phone: "+14155550999" },
      campaign: { name: "Launch", goal: "Book", voicemailMessage: "Hi {{lead.name}} from {{campaign.name}}" },
      step: { body: "Hello there" }
    }, "agent_base");
    expect(result.status).toBe("started");
    expect(calls[0].body.voicemail_message).toBeUndefined();
    expect(calls[0].body.voicemail_option).toBeUndefined();
    expect(calls[0].body.agent_override).toEqual({
      agent: {
        voicemail_option: {
          action: { type: "static_text", text: "Hi Ada from Launch" }
        }
      }
    });
    expect(calls[0].body.override_agent_id).toBe("agent_base");
    expect(calls[0].body.from_number).toBe("+14155550100");
  });

  it("publishes tuned generated callers with the version returned by update-agent", async () => {
    process.env.RETELL_FROM_NUMBER = "+14155550100";
    const calls = installFetch((call) => {
      if (call.pathname === "/update-agent/agent_gen" && call.method === "PATCH") {
        return jsonResponse({
          agent_id: "agent_gen",
          version: 4,
          response_engine: { type: "retell-llm", llm_id: "llm_1" }
        });
      }
      if (call.pathname === "/publish-agent-version/agent_gen") return jsonResponse({});
      if (call.pathname === "/get-agent/agent_gen" && call.method === "GET") {
        return jsonResponse({
          agent_id: "agent_gen",
          version: 4,
          response_engine: { type: "retell-llm", llm_id: "llm_1" }
        });
      }
      if (call.pathname === "/update-retell-llm/llm_1") return jsonResponse({ llm_id: "llm_1" });
      if (call.pathname === "/v2/create-phone-call") return jsonResponse({ call_id: "call_9", agent_id: "agent_gen" });
      throw new Error(`unexpected ${call.method} ${call.pathname}`);
    });

    const result = await startAiCall({
      lead: { name: "Ada", company: "Acme", phone: "+14155550999" },
      campaign: {
        name: "Launch",
        goal: "Book",
        retellBaseAgentId: "agent_base",
        retellGeneratedAgentId: "agent_gen"
      },
      step: { body: "Hello" }
    }, "agent_base");

    expect(result.status).toBe("started");
    expect(calls.map((call) => `${call.method} ${call.pathname}`)).toEqual([
      "PATCH /update-agent/agent_gen",
      "POST /publish-agent-version/agent_gen",
      "GET /get-agent/agent_gen",
      "PATCH /update-retell-llm/llm_1",
      "POST /v2/create-phone-call"
    ]);
    expect(calls[1].body).toEqual({ version: 4 });
    assertCurrentRetellCalls(calls);
  });
});
