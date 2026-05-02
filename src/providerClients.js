const https = require("https");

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

function render(template, context) {
  return String(template || "")
    .replaceAll("{{lead.name}}", context.lead.name)
    .replaceAll("{{lead.company}}", context.lead.company)
    .replaceAll("{{campaign.name}}", context.campaign.name);
}

function extractSubject(message, fallback) {
  return String(message || "").split("\n")[0].replace(/^Subject:\s*/i, "") || fallback;
}

function stripSubject(message) {
  return String(message || "").replace(/^Subject:.*?(\r?\n){1,2}/i, "");
}

function requestJson(options, payload) {
  return new Promise((resolve) => {
    const req = https.request(options, (res) => {
      const chunks = [];
      res.on("data", (chunk) => chunks.push(chunk));
      res.on("end", () => {
        const raw = Buffer.concat(chunks).toString("utf8");
        let json = {};
        try {
          json = raw ? JSON.parse(raw) : {};
        } catch {
          json = { raw };
        }
        resolve({ ok: res.statusCode >= 200 && res.statusCode < 300, statusCode: res.statusCode, json });
      });
    });
    req.on("error", (error) => resolve({ ok: false, statusCode: 0, json: { error: error.message } }));
    req.write(JSON.stringify(payload));
    req.end();
  });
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
  const result = await requestJson({
    hostname: "api.resend.com",
    path: "/emails",
    method: "POST",
    headers: {
      authorization: `Bearer ${process.env.RESEND_API_KEY}`,
      "content-type": "application/json"
    }
  }, payload);
  return {
    status: result.ok ? "sent" : "failed",
    provider: "resend",
    id: result.json.id,
    detail: result.ok ? "Email sent by Resend." : JSON.stringify(result.json)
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
    const result = await requestJson({
      hostname: "api.telnyx.com",
      path: "/v2/messages",
      method: "POST",
      headers: {
        authorization: `Bearer ${process.env.TELNYX_API_KEY}`,
        "content-type": "application/json"
      }
    }, {
      from: process.env.TELNYX_FROM_NUMBER,
      to: context.lead.phone,
      text: message
    });
    return {
      status: result.ok ? "sent" : "failed",
      provider: "telnyx",
      id: result.json.data && result.json.data.id,
      detail: result.ok ? "SMS sent by Telnyx." : JSON.stringify(result.json)
    };
  }
  const params = new URLSearchParams({
    To: context.lead.phone,
    From: process.env.TWILIO_FROM_NUMBER,
    Body: message
  });
  const auth = Buffer.from(`${process.env.TWILIO_ACCOUNT_SID}:${process.env.TWILIO_AUTH_TOKEN}`).toString("base64");
  const result = await new Promise((resolve) => {
    const req = https.request({
      hostname: "api.twilio.com",
      path: `/2010-04-01/Accounts/${process.env.TWILIO_ACCOUNT_SID}/Messages.json`,
      method: "POST",
      headers: {
        authorization: `Basic ${auth}`,
        "content-type": "application/x-www-form-urlencoded",
        "content-length": Buffer.byteLength(params.toString())
      }
    }, (res) => {
      const chunks = [];
      res.on("data", (chunk) => chunks.push(chunk));
      res.on("end", () => {
        const raw = Buffer.concat(chunks).toString("utf8");
        let json = {};
        try { json = JSON.parse(raw); } catch { json = { raw }; }
        resolve({ ok: res.statusCode >= 200 && res.statusCode < 300, json });
      });
    });
    req.on("error", (error) => resolve({ ok: false, json: { error: error.message } }));
    req.write(params.toString());
    req.end();
  });
  return {
    status: result.ok ? "sent" : "failed",
    provider: "twilio",
    id: result.json.sid,
    detail: result.ok ? "SMS sent by Twilio." : JSON.stringify(result.json)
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
  const agentId = selectedAgentId || process.env.RETELL_AGENT_ID || undefined;
  const payload = {
    from_number: process.env.RETELL_FROM_NUMBER,
    to_number: context.lead.phone,
    retell_llm_dynamic_variables: {
      lead_name: context.lead.name,
      lead_company: context.lead.company,
      campaign_name: context.campaign.name,
      campaign_goal: context.campaign.goal,
      call_script: script
    }
  };
  if (agentId) payload.override_agent_id = agentId;
  const result = await requestJson({
    hostname: "api.retellai.com",
    path: "/v2/create-phone-call",
    method: "POST",
    headers: {
      authorization: `Bearer ${process.env.RETELL_API_KEY}`,
      "content-type": "application/json"
    }
  }, payload);
  return {
    status: result.ok ? "started" : "failed",
    provider: "retell",
    id: result.json.call_id || result.json.callId,
    detail: result.ok ? "Retell AI phone call started." : JSON.stringify(result.json)
  };
}

async function getAiCall(callId) {
  if (!has(process.env.RETELL_API_KEY)) {
    return { ok: false, detail: "Missing RETELL_API_KEY." };
  }
  const result = await new Promise((resolve) => {
    const req = https.request({
      hostname: "api.retellai.com",
      path: `/v2/get-call/${encodeURIComponent(callId)}`,
      method: "GET",
      headers: {
        authorization: `Bearer ${process.env.RETELL_API_KEY}`
      }
    }, (res) => {
      const chunks = [];
      res.on("data", (chunk) => chunks.push(chunk));
      res.on("end", () => {
        const raw = Buffer.concat(chunks).toString("utf8");
        let json = {};
        try { json = raw ? JSON.parse(raw) : {}; } catch { json = { raw }; }
        resolve({ ok: res.statusCode >= 200 && res.statusCode < 300, json });
      });
    });
    req.on("error", (error) => resolve({ ok: false, json: { error: error.message } }));
    req.end();
  });
  return result.ok ? { ok: true, call: result.json } : { ok: false, detail: JSON.stringify(result.json) };
}

async function listRetellPhoneNumbers() {
  if (!has(process.env.RETELL_API_KEY)) return { numbers: [], mode: "unconfigured", detail: "Add RETELL_API_KEY to load live numbers." };
  const result = await new Promise((resolve) => {
    const req = https.request({
      hostname: "api.retellai.com",
      path: "/v2/list-phone-numbers",
      method: "GET",
      headers: { authorization: `Bearer ${process.env.RETELL_API_KEY}` }
    }, (res) => {
      const chunks = [];
      res.on("data", (chunk) => chunks.push(chunk));
      res.on("end", () => {
        const raw = Buffer.concat(chunks).toString("utf8");
        let json = {};
        try { json = raw ? JSON.parse(raw) : {}; } catch { json = { raw }; }
        resolve({ ok: res.statusCode >= 200 && res.statusCode < 300, json });
      });
    });
    req.on("error", (error) => resolve({ ok: false, json: { error: error.message } }));
    req.end();
  });
  const source = Array.isArray(result.json.items) ? result.json.items : [];
  return {
    numbers: source.map((item) => ({
      phoneNumber: item.phone_number,
      outboundAgentId: item.outbound_agent_id,
      type: item.phone_number_type
    })).filter((item) => item.phoneNumber),
    mode: result.ok ? "live" : "error",
    detail: result.ok ? "Phone numbers loaded." : JSON.stringify(result.json)
  };
}

async function listRetellAgents() {
  if (!has(process.env.RETELL_API_KEY)) return { agents: [], mode: "unconfigured", detail: "Add RETELL_API_KEY to load live agents." };
  const phoneNumbers = await listRetellPhoneNumbers();
  const outboundDefaults = new Set((phoneNumbers.numbers || []).map((item) => item.outboundAgentId).filter(Boolean));
  const result = await new Promise((resolve) => {
    const req = https.request({
      hostname: "api.retellai.com",
      path: "/list-agents",
      method: "GET",
      headers: { authorization: `Bearer ${process.env.RETELL_API_KEY}` }
    }, (res) => {
      const chunks = [];
      res.on("data", (chunk) => chunks.push(chunk));
      res.on("end", () => {
        const raw = Buffer.concat(chunks).toString("utf8");
        let json = {};
        try { json = raw ? JSON.parse(raw) : {}; } catch { json = { raw }; }
        resolve({ ok: res.statusCode >= 200 && res.statusCode < 300, json });
      });
    });
    req.on("error", (error) => resolve({ ok: false, json: { error: error.message } }));
    req.end();
  });
  const source = Array.isArray(result.json) ? result.json : result.json.agents || [];
  const byId = new Map();
  for (const agent of source) {
    const id = agent.agent_id || agent.agentId || agent.id;
    if (!id) continue;
    const isPublished = Boolean(agent.is_published || agent.published_version !== null && agent.published_version !== undefined);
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
    detail: result.ok ? `${agents.length} published/callable agents loaded. Draft agents hidden.` : JSON.stringify(result.json)
  };
}

module.exports = { ENV_KEYS, sendEmail, sendSms, startAiCall, getAiCall, listRetellAgents, listRetellPhoneNumbers, providerStatus };
