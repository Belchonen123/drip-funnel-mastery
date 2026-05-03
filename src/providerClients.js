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
      retellAgentId: has(process.env.RETELL_AGENT_ID) ? "configured" : "select or phone default"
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

// Single-pass placeholder render. The previous chained `.replaceAll()`
// was injectable: if a lead's name contained `{{booking.url}}`, the next
// pass would expand it. Single regex pass with a value-lookup function
// closes that and is faster than 4 string scans.
function render(template, context) {
  const bookingUrl = calendar.bookingUrlFor(context.campaign);
  const values = {
    "lead.name": String((context.lead && context.lead.name) || ""),
    "lead.company": String((context.lead && context.lead.company) || ""),
    "campaign.name": String((context.campaign && context.campaign.name) || ""),
    "booking.url": String(bookingUrl || "")
  };
  return String(template || "").replace(/\{\{\s*([\w.]+)\s*\}\}/g, (match, key) => (
    Object.prototype.hasOwnProperty.call(values, key) ? values[key] : match
  ));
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

async function sendEmail(context) {
  const message = render(context.step.body, context);
  let html = context.step.html ? render(context.step.html, context) : "";
  if (!context.lead.email) {
    return { status: "skipped", provider: "none", detail: "Lead has no email address." };
  }
  const status = providerStatus();
  if (!status.email.ready) {
    return blocked("Email", "resend", status.email.missing);
  }
  // Email tracking: inject open pixel + wrap links so we capture
  // open/click activity. No-op when EMAIL_TRACKING_BASE_URL is unset.
  // Uses lazy require to avoid circular import (emailTracking pulls
  // nothing from providerClients but it's prudent).
  const tracking = require("./emailTracking");
  if (html && context.step.activityId && tracking.isEnabled()) {
    html = tracking.instrument(html, context.step.activityId);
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
    return {
      status: result.ok ? "sent" : "failed",
      provider: "telnyx",
      id: result.json.data && result.json.data.id,
      detail: result.ok ? "SMS sent by Telnyx." : failureDetail(result.json)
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
  // Agent resolution: explicit per-launch > env default > nothing (Retell
  // falls back to the phone number's default outbound agent in the dashboard).
  // Track the source so the activity detail can show which path won.
  let agentId;
  let agentSource;
  if (has(selectedAgentId)) { agentId = String(selectedAgentId).trim(); agentSource = "campaign"; }
  else if (has(process.env.RETELL_AGENT_ID)) { agentId = String(process.env.RETELL_AGENT_ID).trim(); agentSource = "env"; }
  else { agentId = undefined; agentSource = "phone-number-default"; }

  // Optional: push the campaign's call script into the Retell LLM as the
  // agent's general_prompt, so the AI actually says what's in the touch map
  // instead of running off whatever generic prompt the agent was created
  // with. Single-tenant safe; for multi-tenant, give each tenant its own
  // agent so concurrent updates don't clobber each other.
  let promptUpdate = null;
  if (agentId && process.env.RETELL_AUTO_PROMPT_UPDATE === "1") {
    const composed = [
      `You are calling ${context.lead.name || "the lead"}${context.lead.company ? ` from ${context.lead.company}` : ""} on behalf of ${context.campaign.name || "this campaign"}.`,
      context.campaign.goal ? `Goal: ${context.campaign.goal}.` : "",
      context.campaign.tone ? `Tone: ${context.campaign.tone}.` : "",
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
  // and hang up instead of letting the AI agent talk to dead air at
  // ~$0.07/min. Per-campaign override > env default.
  const vmCampaign = String((context.campaign && context.campaign.voicemailMessage) || "").trim();
  const vmEnv = String(process.env.RETELL_VOICEMAIL_MESSAGE || "").trim();
  const vmTemplate = vmCampaign || vmEnv;
  if (vmTemplate) {
    payload.voicemail_message = String(vmTemplate)
      .replaceAll("{{lead.name}}", context.lead.name || "there")
      .replaceAll("{{lead.company}}", context.lead.company || "")
      .replaceAll("{{campaign.name}}", context.campaign.name || "")
      .slice(0, 600);
  }
  const result = await httpJson("https://api.retellai.com/v2/create-phone-call", {
    headers: { authorization: `Bearer ${process.env.RETELL_API_KEY}` },
    body: payload
  });
  const promptNote = promptUpdate
    ? (promptUpdate.ok ? " Prompt synced." : ` Prompt sync skipped: ${promptUpdate.detail}.`)
    : "";
  const agentNote = agentId
    ? ` Agent: ${agentId} (source: ${agentSource}).`
    : ` Agent: phone-number default (no override sent).`;
  return {
    status: result.ok ? "started" : "failed",
    provider: "retell",
    id: result.json.call_id || result.json.callId,
    agentId: agentId || null,
    agentSource,
    detail: result.ok ? `Retell AI phone call started.${agentNote}${promptNote}` : failureDetail(result.json)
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

async function listRetellPhoneNumbers() {
  if (!has(process.env.RETELL_API_KEY)) return { numbers: [], mode: "unconfigured", detail: "Add RETELL_API_KEY to load live numbers." };
  const result = await httpJson("https://api.retellai.com/v2/list-phone-numbers", {
    method: "GET",
    headers: { authorization: `Bearer ${process.env.RETELL_API_KEY}` }
  });
  const source = Array.isArray(result.json.items) ? result.json.items : [];
  return {
    numbers: source.map((item) => ({
      phoneNumber: item.phone_number,
      outboundAgentId: item.outbound_agent_id,
      type: item.phone_number_type
    })).filter((item) => item.phoneNumber),
    mode: result.ok ? "live" : "error",
    detail: result.ok ? "Phone numbers loaded." : failureDetail(result.json)
  };
}

async function listRetellAgents() {
  if (!has(process.env.RETELL_API_KEY)) return { agents: [], mode: "unconfigured", detail: "Add RETELL_API_KEY to load live agents." };
  const phoneNumbers = await listRetellPhoneNumbers();
  const outboundDefaults = new Set((phoneNumbers.numbers || []).map((item) => item.outboundAgentId).filter(Boolean));
  const result = await httpJson("https://api.retellai.com/list-agents", {
    method: "GET",
    headers: { authorization: `Bearer ${process.env.RETELL_API_KEY}` }
  });
  const source = Array.isArray(result.json) ? result.json : result.json.agents || [];
  const byId = new Map();
  for (const agent of source) {
    const id = agent.agent_id || agent.agentId || agent.id;
    if (!id) continue;
    const isPublished = Boolean(agent.is_published || (agent.published_version !== null && agent.published_version !== undefined));
    if (!isPublished) continue;
    const version = Number(agent.version || agent.agent_version || agent.published_version || 0);
    const item = {
      id,
      name: agent.agent_name || agent.name || "Unnamed agent",
      status: outboundDefaults.has(id) ? "published - phone default" : "published",
      version,
      isPhoneDefault: outboundDefaults.has(id)
    };
    const existing = byId.get(id);
    if (!existing || item.isPhoneDefault || item.version > existing.version) byId.set(id, item);
  }
  const agents = [...byId.values()].sort((a, b) => {
    if (a.isPhoneDefault && !b.isPhoneDefault) return -1;
    if (!a.isPhoneDefault && b.isPhoneDefault) return 1;
    return a.name.localeCompare(b.name);
  });
  return {
    agents,
    mode: result.ok ? "live" : "error",
    detail: result.ok ? `${agents.length} published/callable agents loaded. Draft agents hidden.` : failureDetail(result.json)
  };
}

module.exports = { ENV_KEYS, sendEmail, sendSms, startAiCall, getAiCall, listRetellAgents, listRetellPhoneNumbers, providerStatus, httpJson, updateRetellAgentPrompt, render };
