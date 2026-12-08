const HTTP_TIMEOUT_MS = Number(process.env.HTTP_TIMEOUT_MS || 20_000);

function has(value) {
  return Boolean(String(value || "").trim());
}

const ENV_KEYS = [
  "RESEND_API_KEY",
  "EMAIL_FROM",
  "ANTHROPIC_API_KEY",
  "TELNYX_API_KEY",
  "TELNYX_FROM_NUMBER",
  "TWILIO_ACCOUNT_SID",
  "TWILIO_AUTH_TOKEN",
  "TWILIO_FROM_NUMBER",
  "RETELL_API_KEY",
  "RETELL_FROM_NUMBER",
  "RETELL_AGENT_ID",
  "RETELL_WEBHOOK_SECRET",
  "SLACK_WEBHOOK_URL",
  "HUBSPOT_PRIVATE_APP_TOKEN",
  "CALENDAR_BOOKING_URL",
  "SENDGRID_INBOUND_SECRET",
  "TELNYX_INBOUND_SECRET",
  "CONVEX_URL",
  "CONVEX_DEPLOY_KEY"
];

function providerStatus() {
  const emailMissing = [];
  if (!has(process.env.RESEND_API_KEY)) emailMissing.push("RESEND_API_KEY");
  if (!has(process.env.EMAIL_FROM)) emailMissing.push("EMAIL_FROM");

  const aiMissing = [];
  if (!has(process.env.ANTHROPIC_API_KEY)) aiMissing.push("ANTHROPIC_API_KEY");

  const telnyxMissing = [];
  if (!has(process.env.TELNYX_API_KEY)) telnyxMissing.push("TELNYX_API_KEY");
  if (!has(process.env.TELNYX_FROM_NUMBER)) telnyxMissing.push("TELNYX_FROM_NUMBER");

  const twilioMissing = [];
  if (!has(process.env.TWILIO_ACCOUNT_SID)) twilioMissing.push("TWILIO_ACCOUNT_SID");
  if (!has(process.env.TWILIO_AUTH_TOKEN)) twilioMissing.push("TWILIO_AUTH_TOKEN");
  if (!has(process.env.TWILIO_FROM_NUMBER)) twilioMissing.push("TWILIO_FROM_NUMBER");

  const telnyxReady = telnyxMissing.length === 0;
  const twilioReady = twilioMissing.length === 0;

  const callMissing = [];
  if (!has(process.env.RETELL_API_KEY)) callMissing.push("RETELL_API_KEY");
  if (!has(process.env.RETELL_FROM_NUMBER)) callMissing.push("RETELL_FROM_NUMBER");

  return {
    email: {
      provider: "resend",
      ready: emailMissing.length === 0,
      status: emailMissing.length === 0 ? "live" : "needs setup",
      missing: emailMissing
    },
    ai: {
      provider: "claude",
      ready: aiMissing.length === 0,
      status: aiMissing.length === 0 ? "live" : "needs setup",
      missing: aiMissing
    },
    sms: {
      provider: telnyxReady ? "telnyx" : "telnyx or twilio",
      ready: telnyxReady || twilioReady,
      status: telnyxReady || twilioReady ? "live" : "needs setup",
      missing: telnyxReady || twilioReady ? [] : telnyxMissing,
      fallbackMissing: twilioMissing
    },
    calls: {
      provider: "retell",
      ready: callMissing.length === 0,
      status: callMissing.length === 0 ? "live" : "needs setup",
      missing: callMissing,
      retellAgentId: has(process.env.RETELL_AGENT_ID) ? "env default configured" : "campaign agent required"
    }
  };
}

function blocked(channel, provider, missing) {
  return {
    status: "blocked",
    provider,
    detail: `${channel} was not sent. Missing ${missing.join(", ")}. Add it in Provider setup, then relaunch or retry this touch.`
  };
}

const calendar = require("./integrations/calendar");

function render(template, context) {
  const bookingUrl = calendar.bookingUrlFor(context.campaign);
  return String(template || "")
    .replaceAll("{{lead.name}}", context.lead.name)
    .replaceAll("{{lead.company}}", context.lead.company)
    .replaceAll("{{campaign.name}}", context.campaign.name)
    .replaceAll("{{booking.url}}", bookingUrl);
}

function extractSubject(message, fallback) {
  return String(message || "").split("\n")[0].replace(/^Subject:\s*/i, "") || fallback;
}

function stripSubject(message) {
  return String(message || "").replace(/^Subject:.*?(\r?\n){1,2}/i, "");
}

async function safeJson(response) {
  const text = await response.text();
  if (!text) return {};
  try { return JSON.parse(text); } catch { return { raw: text }; }
}

/**
 * @param {string} url
 * @param {{ method?: string, headers?: Record<string, string>, body?: any, timeoutMs?: number }} [options]
 * @returns {Promise<{ ok: boolean, statusCode: number, json: any }>}
 */
async function httpJson(url, { method = "POST", headers = {}, body, timeoutMs = HTTP_TIMEOUT_MS } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, {
      method,
      headers: { "content-type": "application/json", ...headers },
      body: body !== undefined ? (typeof body === "string" ? body : JSON.stringify(body)) : undefined,
      signal: controller.signal
    });
    return { ok: response.ok, statusCode: response.status, json: await safeJson(response) };
  } catch (error) {
    const detail = error.name === "AbortError" ? `Request timed out after ${timeoutMs}ms.` : error.message;
    return { ok: false, statusCode: 0, json: { error: detail } };
  } finally {
    clearTimeout(timer);
  }
}

function failureDetail(json) {
  // Avoid echoing back potentially-large or sensitive provider responses verbatim.
  if (json && typeof json === "object" && json.error) return String(json.error).slice(0, 500);
  if (json && typeof json === "object" && json.message) return String(json.message).slice(0, 500);
  return "Provider rejected the request.";
}

function telnyxDeliveryResult(json) {
  const data = json && json.data ? json.data : json;
  const recipient = Array.isArray(data && data.to) ? data.to[0] : null;
  const deliveryStatus = String((recipient && recipient.status) || data?.status || "").trim();
  const errors = Array.isArray(data && data.errors) ? data.errors : [];
  const errorText = errors
    .map((error) => [error.title, error.detail].filter(Boolean).join(": "))
    .filter(Boolean)
    .join(" ");
  if (deliveryStatus === "delivery_failed" || errors.length) {
    return {
      status: "failed",
      detail: errorText || `Telnyx delivery status: ${deliveryStatus || "failed"}.`
    };
  }
  if (deliveryStatus) {
    return { status: "sent", detail: `SMS accepted by Telnyx. Delivery status: ${deliveryStatus}.` };
  }
  return { status: "sent", detail: "SMS accepted by Telnyx." };
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function retellEngine(agent) {
  return (agent && agent.response_engine) || {};
}

function retellEngineType(agent) {
  return String(retellEngine(agent).type || "").trim();
}

function retellLlmId(agent) {
  const engine = retellEngine(agent);
  return engine.llm_id || engine.llmId || "";
}

function isRetellLlmAgent(agent) {
  return Boolean(retellLlmId(agent));
}

function buildGeneratedCallerPrompt() {
  return [
    "You are the generated AI caller for Drip Funnel Mastery.",
    "Your job is to run the campaign-specific call below in short, natural turns.",
    "",
    "Current lead:",
    "- Name: {{lead_name}}",
    "- Company: {{lead_company}}",
    "",
    "Current campaign:",
    "- Name: {{campaign_name}}",
    "- Goal: {{campaign_goal}}",
    "",
    "Campaign call script:",
    "{{call_script}}",
    "",
    "Rules:",
    "- The campaign call script is the source of truth for this call.",
    "- Do not use any old Retell dashboard script, inbound intake script, or unrelated company script.",
    "- Do not mention Alegria Home Care, home care, or inbound intake unless those words appear in the campaign call script.",
    "- Do not read the full script as a monologue. Use it as the plan for the conversation.",
    "- Keep each speaking turn to 1 or 2 short sentences, then pause.",
    "- Ask one question at a time and wait for the lead.",
    "- If the lead interrupts, stop immediately and respond to what they said.",
    "- Start with a brief opening, then adapt naturally to the lead's response.",
    "- Keep the call concise, conversational, and focused on booking or confirming the next useful step.",
    "- If the lead asks not to be contacted again, politely acknowledge and end the call."
  ].join("\n");
}

function generatedCallerTuning() {
  return {
    responsiveness: Number(process.env.RETELL_GENERATED_RESPONSIVENESS || 0.85),
    interruption_sensitivity: Number(process.env.RETELL_GENERATED_INTERRUPTION_SENSITIVITY || 0.95),
    enable_dynamic_responsiveness: true,
    enable_backchannel: false,
    reminder_trigger_ms: Number(process.env.RETELL_GENERATED_REMINDER_TRIGGER_MS || 15000),
    reminder_max_count: Number(process.env.RETELL_GENERATED_REMINDER_MAX_COUNT || 1),
    max_call_duration_ms: Number(process.env.RETELL_GENERATED_MAX_CALL_DURATION_MS || 300000)
  };
}

function generatedAgentName(campaign) {
  const raw = String((campaign && campaign.name) || "Campaign").replace(/\s+/g, " ").trim();
  return `Drip Generated Caller - ${raw}`.slice(0, 80);
}

function retellHeaders() {
  return { authorization: `Bearer ${process.env.RETELL_API_KEY}` };
}

const RETELL_LIST_LIMIT = 1000;
const RETELL_MAX_LIST_PAGES = 20;

function retellListUrl(pathname, paginationKey) {
  const url = new URL(`https://api.retellai.com${pathname}`);
  url.searchParams.set("limit", String(RETELL_LIST_LIMIT));
  if (paginationKey) url.searchParams.set("pagination_key", paginationKey);
  return url.toString();
}

function pageItemsFrom(json) {
  if (Array.isArray(json)) return json;
  if (json && Array.isArray(json.items)) return json.items;
  if (json && Array.isArray(json.agents)) return json.agents;
  return [];
}

/**
 * Walk a paginated Retell list. limit and pagination_key stay on the query
 * string; filter_criteria stays in the JSON body. Callers receive every page's
 * items, not just the first page.
 */
async function retellListAll(pathname, body) {
  const items = [];
  let paginationKey = "";
  let lastJson = {};
  for (let page = 0; page < RETELL_MAX_LIST_PAGES; page += 1) {
    const result = await httpJson(retellListUrl(pathname, paginationKey), {
      method: "POST",
      headers: retellHeaders(),
      body: body === undefined ? {} : body
    });
    lastJson = result.json && typeof result.json === "object" ? result.json : {};
    if (!result.ok) return { ok: false, items: [], json: lastJson, truncated: false };
    const pageItems = pageItemsFrom(lastJson);
    items.push(...pageItems);
    const nextKey = !Array.isArray(lastJson) && lastJson.has_more
      ? String(lastJson.pagination_key || "").trim()
      : "";
    if (!nextKey || nextKey === paginationKey || pageItems.length === 0) {
      const stalled = Boolean(!Array.isArray(lastJson) && lastJson.has_more);
      return { ok: true, items, json: lastJson, truncated: stalled };
    }
    paginationKey = nextKey;
  }
  return {
    ok: true,
    items,
    json: lastJson,
    truncated: Boolean(!Array.isArray(lastJson) && lastJson.has_more)
  };
}

function agentVersionNumber(agent) {
  if (!agent || typeof agent !== "object") return null;
  const raw = agent.version ?? agent.agent_version;
  if (raw === undefined || raw === null || raw === "") return null;
  const version = Number(raw);
  return Number.isInteger(version) && version >= 0 ? version : null;
}

async function resolveAgentVersion(agentId, agent) {
  const direct = agentVersionNumber(agent);
  if (direct !== null) return { ok: true, version: direct };
  const current = await getRetellAgent(agentId);
  if (!current.ok) return current;
  const version = agentVersionNumber(current.agent);
  if (version === null) return { ok: false, detail: "Retell did not return an agent version to publish." };
  return { ok: true, version };
}

async function publishRetellAgentVersion(agentId, version) {
  const numeric = Number(version);
  if (!Number.isInteger(numeric) || numeric < 0) {
    return { ok: false, detail: "publish-agent-version requires a numeric version." };
  }
  const publishResp = await httpJson(`https://api.retellai.com/publish-agent-version/${encodeURIComponent(agentId)}`, {
    headers: retellHeaders(),
    body: { version: numeric },
    timeoutMs: 10000
  });
  if (!publishResp.ok) return { ok: false, detail: failureDetail(publishResp.json) };
  return { ok: true, detail: "Agent version published." };
}

async function getRetellAgent(agentId) {
  if (!has(process.env.RETELL_API_KEY)) return { ok: false, detail: "Missing RETELL_API_KEY." };
  if (!agentId) return { ok: false, detail: "agentId is required." };
  const agentResp = await httpJson(`https://api.retellai.com/get-agent/${encodeURIComponent(agentId)}`, {
    method: "GET",
    headers: { authorization: `Bearer ${process.env.RETELL_API_KEY}` },
    timeoutMs: 8000
  });
  return agentResp.ok
    ? { ok: true, agent: agentResp.json }
    : { ok: false, detail: `get-agent failed: ${failureDetail(agentResp.json)}` };
}

function generatedAgentBody(baseAgent, llmId, campaign) {
  const body = {
    response_engine: { type: "retell-llm", llm_id: llmId },
    agent_name: generatedAgentName(campaign)
  };
  const copyKeys = [
    "voice_id",
    "voice_model",
    "voice_temperature",
    "voice_speed",
    "volume",
    "responsiveness",
    "interruption_sensitivity",
    "enable_backchannel",
    "backchannel_frequency",
    "backchannel_words",
    "ambient_sound",
    "ambient_sound_volume",
    "language",
    "end_call_after_silence_ms",
    "max_call_duration_ms",
    "normalize_for_speech",
    "pronunciation_dictionary",
    "boosted_keywords"
  ];
  for (const key of copyKeys) {
    if (baseAgent && baseAgent[key] !== undefined && baseAgent[key] !== null && baseAgent[key] !== "") {
      body[key] = baseAgent[key];
    }
  }
  return { ...body, ...generatedCallerTuning() };
}

async function tuneGeneratedRetellAgent(agentId) {
  if (!has(process.env.RETELL_API_KEY)) return { ok: false, detail: "Missing RETELL_API_KEY." };
  if (!agentId) return { ok: false, detail: "agentId is required." };
  const patchResp = await httpJson(`https://api.retellai.com/update-agent/${encodeURIComponent(agentId)}`, {
    method: "PATCH",
    headers: { authorization: `Bearer ${process.env.RETELL_API_KEY}` },
    body: generatedCallerTuning(),
    timeoutMs: 10000
  });
  if (!patchResp.ok) return { ok: false, detail: `update-agent tuning failed: ${failureDetail(patchResp.json)}` };
  const version = await resolveAgentVersion(agentId, patchResp.json);
  if (!version.ok) return { ok: false, detail: version.detail };
  const publishResp = await publishRetellAgentVersion(agentId, version.version);
  if (!publishResp.ok) return { ok: false, detail: `publish-agent-version tuning failed: ${publishResp.detail}` };
  return { ok: true, detail: "Generated Retell caller tuning updated." };
}

async function createGeneratedRetellAgent(baseAgentId, campaign) {
  if (!has(process.env.RETELL_API_KEY)) return { ok: false, detail: "Missing RETELL_API_KEY." };
  if (!baseAgentId) return { ok: false, detail: "baseAgentId is required." };
  if (process.env.RETELL_AUTO_GENERATED_AGENTS === "0") {
    return { ok: false, detail: "Selected agent is a Retell conversation-flow agent. RETELL_AUTO_GENERATED_AGENTS=0 disables generated prompt callers." };
  }
  const base = await getRetellAgent(baseAgentId);
  if (!base.ok) return base;
  if (isRetellLlmAgent(base.agent)) {
    return { ok: true, agentId: baseAgentId, llmId: retellLlmId(base.agent), reused: true, detail: "Selected agent already uses a Retell LLM." };
  }

  const llmResp = await httpJson("https://api.retellai.com/create-retell-llm", {
    headers: { authorization: `Bearer ${process.env.RETELL_API_KEY}` },
    body: {
      general_prompt: buildGeneratedCallerPrompt(),
      model: process.env.RETELL_GENERATED_LLM_MODEL || "gpt-4o-mini",
      start_speaker: "agent"
    },
    timeoutMs: 10000
  });
  if (!llmResp.ok) return { ok: false, detail: `create-retell-llm failed: ${failureDetail(llmResp.json)}` };
  const llmId = llmResp.json.llm_id || llmResp.json.llmId || llmResp.json.id;
  if (!llmId) return { ok: false, detail: "create-retell-llm succeeded but did not return llm_id." };

  const agentResp = await httpJson("https://api.retellai.com/create-agent", {
    headers: { authorization: `Bearer ${process.env.RETELL_API_KEY}` },
    body: generatedAgentBody(base.agent, llmId, campaign),
    timeoutMs: 10000
  });
  if (!agentResp.ok) return { ok: false, llmId, detail: `create-agent failed: ${failureDetail(agentResp.json)}` };
  const agentId = agentResp.json.agent_id || agentResp.json.agentId || agentResp.json.id;
  if (!agentId) return { ok: false, llmId, detail: "create-agent succeeded but did not return agent_id." };

  const version = await resolveAgentVersion(agentId, agentResp.json);
  if (!version.ok) return { ok: false, llmId, agentId, detail: version.detail };
  const publishResp = await publishRetellAgentVersion(agentId, version.version);
  if (!publishResp.ok) return { ok: false, llmId, agentId, detail: `publish-agent-version failed: ${publishResp.detail}` };
  return {
    ok: true,
    llmId,
    agentId,
    baseAgentId,
    reused: false,
    detail: `Generated Retell LLM caller ${agentId} from base agent ${baseAgentId}.`
  };
}

async function sendEmail(context) {
  const message = render(context.step.body, context);
  const html = context.step.html ? render(context.step.html, context) : "";
  if (!context.lead.email) {
    return { status: "skipped", provider: "none", detail: "Lead has no email address." };
  }
  const status = providerStatus();
  if (!status.email.ready) {
    return blocked("Email", "resend", status.email.missing);
  }
  const payload = {
    from: process.env.EMAIL_FROM,
    to: [context.lead.email],
    subject: context.step.subject || extractSubject(message, context.step.title),
    text: stripSubject(message)
  };
  if (html) payload.html = html;
  const result = await httpJson("https://api.resend.com/emails", {
    headers: { authorization: `Bearer ${process.env.RESEND_API_KEY}` },
    body: payload
  });
  return {
    status: result.ok ? "sent" : "failed",
    provider: "resend",
    id: result.json.id,
    detail: result.ok ? "Email sent by Resend." : failureDetail(result.json)
  };
}

async function sendSms(context) {
  const message = render(context.step.body, context);
  if (!context.lead.phone) {
    return { status: "skipped", provider: "none", detail: "Lead has no phone number." };
  }
  const status = providerStatus();
  if (!status.sms.ready) {
    return blocked("SMS", "telnyx", status.sms.missing);
  }
  if (has(process.env.TELNYX_API_KEY) && has(process.env.TELNYX_FROM_NUMBER)) {
    const result = await httpJson("https://api.telnyx.com/v2/messages", {
      headers: { authorization: `Bearer ${process.env.TELNYX_API_KEY}` },
      body: {
        from: process.env.TELNYX_FROM_NUMBER,
        to: context.lead.phone,
        text: message
      }
    });
    const messageId = result.json.data && result.json.data.id;
    if (result.ok && messageId) {
      const pollMs = Number(process.env.TELNYX_DELIVERY_POLL_MS || 1200);
      if (pollMs > 0) await delay(Math.min(pollMs, 5000));
      const delivery = await httpJson(`https://api.telnyx.com/v2/messages/${encodeURIComponent(messageId)}`, {
        method: "GET",
        headers: { authorization: `Bearer ${process.env.TELNYX_API_KEY}` }
      });
      if (delivery.ok) {
        const final = telnyxDeliveryResult(delivery.json);
        return {
          status: final.status,
          provider: "telnyx",
          id: messageId,
          detail: final.detail
        };
      }
    }
    return {
      status: result.ok ? "sent" : "failed",
      provider: "telnyx",
      id: messageId,
      detail: result.ok ? "SMS accepted by Telnyx. Delivery status not confirmed yet." : failureDetail(result.json)
    };
  }
  const params = new URLSearchParams({
    To: context.lead.phone,
    From: process.env.TWILIO_FROM_NUMBER,
    Body: message
  });
  const auth = Buffer.from(`${process.env.TWILIO_ACCOUNT_SID}:${process.env.TWILIO_AUTH_TOKEN}`).toString("base64");
  const result = await httpJson(`https://api.twilio.com/2010-04-01/Accounts/${process.env.TWILIO_ACCOUNT_SID}/Messages.json`, {
    headers: {
      authorization: `Basic ${auth}`,
      "content-type": "application/x-www-form-urlencoded"
    },
    body: params.toString()
  });
  return {
    status: result.ok ? "sent" : "failed",
    provider: "twilio",
    id: result.json.sid,
    detail: result.ok ? "SMS sent by Twilio." : failureDetail(result.json)
  };
}

async function startAiCall(context, selectedAgentId) {
  const script = render(context.step.body, context);
  if (!context.lead.phone) {
    return { status: "skipped", provider: "none", detail: "Lead has no phone number." };
  }
  const status = providerStatus();
  if (!status.calls.ready) {
    return blocked("AI call", "retell", status.calls.missing);
  }
  // Agent resolution: explicit per-launch > env default. If neither exists,
  // block the call so Retell cannot silently use the phone number's default
  // outbound agent in the dashboard.
  let agentId;
  let agentSource;
  if (has(selectedAgentId)) { agentId = String(selectedAgentId).trim(); agentSource = "campaign"; }
  else if (has(process.env.RETELL_AGENT_ID)) { agentId = String(process.env.RETELL_AGENT_ID).trim(); agentSource = "env"; }
  else { agentId = undefined; agentSource = "phone-number-default"; }
  if (!agentId) {
    return {
      status: "blocked",
      provider: "retell",
      id: null,
      agentId: null,
      requestedAgentId: null,
      agentSource,
      detail: "Retell call blocked: no campaign or env Retell agent selected. Choose a Retell agent so the call does not fall back to the phone number's dashboard default."
    };
  }

  const requestedAgentId = agentId;
  let generatedAgent = null;
  let agentResolveNote = "";
  if (process.env.RETELL_AUTO_PROMPT_UPDATE !== "0") {
    const cachedGenerated = String((context.campaign && context.campaign.retellGeneratedAgentId) || "").trim();
    if (cachedGenerated && String(context.campaign.retellBaseAgentId || "") === requestedAgentId) {
      agentId = cachedGenerated;
      agentSource = "campaign-generated";
      const tuning = await tuneGeneratedRetellAgent(agentId);
      agentResolveNote = ` Generated prompt caller reused from campaign: ${agentId}.${tuning.ok ? " Short-turn tuning synced." : ` Tuning sync skipped: ${tuning.detail}.`}`;
    } else {
      const selected = await getRetellAgent(requestedAgentId);
      if (!selected.ok) {
        return {
          status: "failed",
          provider: "retell",
          id: null,
          agentId: requestedAgentId,
          requestedAgentId,
          agentSource,
          detail: selected.detail
        };
      }
      if (!isRetellLlmAgent(selected.agent)) {
        generatedAgent = await createGeneratedRetellAgent(requestedAgentId, context.campaign);
        if (!generatedAgent.ok) {
          return {
            status: "failed",
            provider: "retell",
            id: null,
            agentId: requestedAgentId,
            requestedAgentId,
            agentSource,
            detail: `Selected Retell agent is a ${retellEngineType(selected.agent) || "non-LLM"} agent, so it cannot receive the generated campaign script. ${generatedAgent.detail}`
          };
        }
        agentId = generatedAgent.agentId;
        agentSource = "campaign-generated";
        if (context.campaign) {
          context.campaign.retellBaseAgentId = requestedAgentId;
          context.campaign.retellGeneratedAgentId = generatedAgent.agentId;
          context.campaign.retellGeneratedLlmId = generatedAgent.llmId;
        }
        agentResolveNote = generatedAgent.reused
          ? ` Selected agent already uses Retell LLM ${generatedAgent.llmId}.`
          : ` Created generated prompt caller ${agentId} from base agent ${requestedAgentId}.`;
      }
    }
  }

  // Optional: push the campaign's call script into the Retell LLM as the
  // agent's general_prompt, so the AI actually says what's in the touch map
  // instead of running off whatever generic prompt the agent was created
  // with. Single-tenant safe; for multi-tenant, give each tenant its own
  // agent so concurrent updates don't clobber each other.
  let promptUpdate = null;
  if (agentId && process.env.RETELL_AUTO_PROMPT_UPDATE !== "0") {
    const composed = [
      `You are calling ${context.lead.name || "the lead"}${context.lead.company ? ` from ${context.lead.company}` : ""} on behalf of ${context.campaign.name || "this campaign"}.`,
      context.campaign.goal ? `Goal: ${context.campaign.goal}.` : "",
      context.campaign.tone ? `Tone: ${context.campaign.tone}.` : "",
      "",
      "Call behavior:",
      "- Keep every speaking turn to 1 or 2 short sentences.",
      "- Do not read the whole script as a monologue.",
      "- Ask one question at a time, then pause so the lead can interrupt or answer.",
      "- If the lead starts talking, stop immediately and respond to them.",
      "- Use the script as the conversation plan, not a word-for-word speech unless a line is short.",
      "",
      "Follow this script naturally. Adapt to objections but keep the script's intent intact:",
      script
    ].filter(Boolean).join("\n");
    try { promptUpdate = await updateRetellAgentPrompt(agentId, composed); }
    catch (error) { promptUpdate = { ok: false, detail: `prompt update threw: ${error.message}` }; }
  }

  const payload = {
    from_number: process.env.RETELL_FROM_NUMBER,
    to_number: context.lead.phone,
    retell_llm_dynamic_variables: {
      lead_name: context.lead.name,
      lead_company: context.lead.company,
      campaign_name: context.campaign.name,
      campaign_goal: context.campaign.goal,
      call_script: script,
      booking_url: calendar.bookingUrlFor(context.campaign) || ""
    }
  };
  if (agentId) payload.override_agent_id = agentId;

  // Voicemail drop: when Retell detects a machine, leave a short message
  // instead of talking to dead air. v2 create-phone-call has no top-level
  // voicemail field. The per-call override is
  // agent_override.agent.voicemail_option. Per-campaign message > env default.
  const vmCampaign = String((context.campaign && context.campaign.voicemailMessage) || "").trim();
  const vmEnv = String(process.env.RETELL_VOICEMAIL_MESSAGE || "").trim();
  const vmTemplate = vmCampaign || vmEnv;
  if (vmTemplate) {
    payload.agent_override = {
      agent: {
        voicemail_option: {
          action: {
            type: "static_text",
            text: String(vmTemplate)
              .replaceAll("{{lead.name}}", context.lead.name || "there")
              .replaceAll("{{lead.company}}", context.lead.company || "")
              .replaceAll("{{campaign.name}}", context.campaign.name || "")
              .slice(0, 600)
          }
        }
      }
    };
  }
  const result = await httpJson("https://api.retellai.com/v2/create-phone-call", {
    headers: { authorization: `Bearer ${process.env.RETELL_API_KEY}` },
    body: payload
  });
  const actualAgentId = result.json.agent_id || result.json.agentId || agentId || null;
  const promptNote = promptUpdate
    ? (promptUpdate.ok ? " Prompt synced." : ` Prompt sync skipped: ${promptUpdate.detail}.`)
    : "";
  const agentNote = agentId
    ? ` Agent requested: ${requestedAgentId} (source: ${agentSource}).${agentId !== requestedAgentId ? ` Using generated caller: ${agentId}.` : ""}${actualAgentId && actualAgentId !== agentId ? ` Retell returned agent: ${actualAgentId}.` : ""}`
    : ` Agent: phone-number default (no override sent).`;
  return {
    status: result.ok ? "started" : "failed",
    provider: "retell",
    id: result.json.call_id || result.json.callId,
    agentId: actualAgentId,
    requestedAgentId: requestedAgentId || null,
    agentSource,
    detail: result.ok ? `Retell AI phone call started.${agentNote}${agentResolveNote}${promptNote}` : failureDetail(result.json)
  };
}

/**
 * Push a fresh general_prompt to the Retell LLM that powers a given agent,
 * so the next call this agent kicks off uses the campaign's script as its
 * actual system prompt (not just a {{call_script}} dynamic variable).
 *
 * Flow: GET /get-agent/:agentId -> response_engine.llm_id ->
 *       PATCH /update-retell-llm/:llmId { general_prompt }
 *
 * Returns { ok, llmId?, detail }.
 *
 * @param {string} agentId
 * @param {string} prompt
 */
async function updateRetellAgentPrompt(agentId, prompt) {
  if (!has(process.env.RETELL_API_KEY)) return { ok: false, detail: "Missing RETELL_API_KEY." };
  if (!agentId || !prompt) return { ok: false, detail: "agentId and prompt are required." };

  const agentResp = await httpJson(`https://api.retellai.com/get-agent/${encodeURIComponent(agentId)}`, {
    method: "GET",
    headers: { authorization: `Bearer ${process.env.RETELL_API_KEY}` },
    timeoutMs: 8000
  });
  if (!agentResp.ok) return { ok: false, detail: `get-agent failed: ${failureDetail(agentResp.json)}` };

  const engine = (agentResp.json && agentResp.json.response_engine) || {};
  const llmId = engine.llm_id || engine.llmId;
  if (!llmId) return { ok: false, detail: "Agent is not backed by a Retell LLM (no llm_id). Cannot patch prompt." };

  const patchResp = await httpJson(`https://api.retellai.com/update-retell-llm/${encodeURIComponent(llmId)}`, {
    method: "PATCH",
    headers: { authorization: `Bearer ${process.env.RETELL_API_KEY}` },
    body: { general_prompt: String(prompt).slice(0, 50_000) },
    timeoutMs: 10000
  });
  if (!patchResp.ok) return { ok: false, llmId, detail: `update-retell-llm failed: ${failureDetail(patchResp.json)}` };
  return { ok: true, llmId, detail: "Retell LLM prompt updated." };
}

async function getAiCall(callId) {
  if (!has(process.env.RETELL_API_KEY)) {
    return { ok: false, detail: "Missing RETELL_API_KEY." };
  }
  const result = await httpJson(`https://api.retellai.com/v2/get-call/${encodeURIComponent(callId)}`, {
    method: "GET",
    headers: { authorization: `Bearer ${process.env.RETELL_API_KEY}` }
  });
  return result.ok ? { ok: true, call: result.json } : { ok: false, detail: failureDetail(result.json) };
}

function phoneOutboundAgentIds(item) {
  const weighted = Array.isArray(item && item.outbound_agents) ? item.outbound_agents : [];
  const ids = [];
  for (const agent of weighted) {
    const id = String((agent && (agent.agent_id || agent.agentId)) || "").trim();
    if (id && !ids.includes(id)) ids.push(id);
  }
  const legacy = String((item && (item.outbound_agent_id || item.outboundAgentId)) || "").trim();
  if (legacy && !ids.includes(legacy)) ids.push(legacy);
  return ids;
}

function listedAgentVersion(agent) {
  const direct = agent.version ?? agent.agent_version ?? agent.published_version;
  if (direct !== undefined && direct !== null && direct !== "") {
    const version = Number(direct);
    if (Number.isFinite(version)) return version;
  }
  const tags = agent.tags && typeof agent.tags === "object" ? Object.values(agent.tags) : [];
  let best = 0;
  for (const tag of tags) {
    const version = Number(tag && tag.version);
    if (Number.isFinite(version) && version > best) best = version;
  }
  return best;
}

function isCallableListedAgent(agent) {
  if (!agent || typeof agent !== "object") return false;
  if (agent.is_suspended === true) return false;
  if (agent.channel && agent.channel !== "voice") return false;
  // Legacy list rows were versions and carried is_published / published_version.
  // POST /v2/list-agents returns unique agents and omits both fields.
  const hasLegacyPublishFlag = Object.prototype.hasOwnProperty.call(agent, "is_published")
    || Object.prototype.hasOwnProperty.call(agent, "published_version");
  if (!hasLegacyPublishFlag) return true;
  return Boolean(agent.is_published || (agent.published_version !== null && agent.published_version !== undefined));
}

async function listRetellPhoneNumbers() {
  if (!has(process.env.RETELL_API_KEY)) return { numbers: [], mode: "unconfigured", detail: "Add RETELL_API_KEY to load live numbers." };
  const listed = await retellListAll("/v2/list-phone-numbers");
  if (!listed.ok) return { numbers: [], mode: "error", detail: failureDetail(listed.json) };
  return {
    numbers: listed.items.map((item) => {
      const outboundAgentIds = phoneOutboundAgentIds(item);
      return {
        phoneNumber: item.phone_number,
        outboundAgentId: outboundAgentIds[0] || "",
        outboundAgentIds,
        type: item.phone_number_type
      };
    }).filter((item) => item.phoneNumber),
    mode: "live",
    detail: listed.truncated ? "Phone numbers loaded. Additional pages were not fetched." : "Phone numbers loaded."
  };
}

const VOICE_AGENT_LIST_BODY = {
  filter_criteria: {
    channel: { type: "string", op: "eq", value: "voice" }
  }
};

async function listRetellAgents() {
  if (!has(process.env.RETELL_API_KEY)) return { agents: [], mode: "unconfigured", detail: "Add RETELL_API_KEY to load live agents." };
  const phoneNumbers = await listRetellPhoneNumbers();
  const outboundDefaults = new Set((phoneNumbers.numbers || []).flatMap((item) => (
    Array.isArray(item.outboundAgentIds) && item.outboundAgentIds.length
      ? item.outboundAgentIds
      : (item.outboundAgentId ? [item.outboundAgentId] : [])
  )));
  const listed = await retellListAll("/v2/list-agents", VOICE_AGENT_LIST_BODY);
  if (!listed.ok) return { agents: [], mode: "error", detail: failureDetail(listed.json) };
  const byId = new Map();
  for (const agent of listed.items) {
    if (!isCallableListedAgent(agent)) continue;
    const id = String(agent.agent_id || agent.agentId || agent.id || "").trim();
    if (!id) continue;
    const version = listedAgentVersion(agent);
    const engineType = retellEngineType(agent);
    const engineKnown = Boolean(engineType);
    const isPhoneDefault = outboundDefaults.has(id);
    const item = {
      id,
      name: agent.agent_name || agent.name || "Unnamed agent",
      status: isPhoneDefault ? "published - phone default" : "published",
      version,
      isPhoneDefault,
      engineType: engineType || "unknown",
      canReceiveGeneratedPrompt: engineKnown ? isRetellLlmAgent(agent) : false,
      generatedPromptMode: engineKnown
        ? (isRetellLlmAgent(agent) ? "direct LLM prompt sync" : "auto-generated LLM caller")
        : (isPhoneDefault ? "published - phone default" : "published")
    };
    const existing = byId.get(id);
    if (!existing || item.isPhoneDefault || item.version > existing.version) byId.set(id, item);
  }
  const agents = [...byId.values()].sort((a, b) => {
    if (a.isPhoneDefault && !b.isPhoneDefault) return -1;
    if (!a.isPhoneDefault && b.isPhoneDefault) return 1;
    return a.name.localeCompare(b.name);
  });
  const detail = listed.truncated
    ? `${agents.length} voice agents loaded. Additional pages were not fetched.`
    : `${agents.length} voice agents loaded.`;
  return { agents, mode: "live", detail };
}

module.exports = {
  ENV_KEYS,
  sendEmail,
  sendSms,
  startAiCall,
  getAiCall,
  listRetellAgents,
  listRetellPhoneNumbers,
  providerStatus,
  httpJson,
  telnyxDeliveryResult,
  updateRetellAgentPrompt,
  buildGeneratedCallerPrompt,
  createGeneratedRetellAgent,
  isRetellLlmAgent,
  retellEngineType
};
