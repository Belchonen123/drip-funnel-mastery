const http = require("node:http");
const path = require("node:path");
const fs = require("node:fs/promises");
const crypto = require("node:crypto");
const { existsSync, mkdirSync, readFileSync } = require("node:fs");
const { URL } = require("node:url");
const { buildCampaign, buildCampaignFast, rewriteActivityWithClaude, generateStepWithClaude } = require("./src/campaignEngine");
const { ENV_KEYS, sendEmail, sendSms, startAiCall, getAiCall, listRetellAgents, listRetellPhoneNumbers, providerStatus } = require("./src/providerClients");
const { classifyReply, classifyReplyWithAi } = require("./src/replyClassifier");
const { adjustForSchedule, resolveSchedule } = require("./src/schedule");
const { computeAnalytics } = require("./src/analytics");
const { applyVariant } = require("./src/variants");
const { computeLeadScore, rescoreAll } = require("./src/scoring");
const { emitEvent } = require("./src/outbox");
const { validate, schemas } = require("./src/schemas");
const { enqueueBranch, findCampaignForLead } = require("./src/branching");
const sse = require("./src/events");
const aiResponder = require("./src/aiResponder");
const enrichment = require("./src/enrichment");
const aiEnrichment = require("./src/aiEnrichment");
const { buildInbox } = require("./src/inbox");
const { draftReplies } = require("./src/replyDrafter");
const signatureParser = require("./src/signatureParser");
const emailTracking = require("./src/emailTracking");
const aiScoring = require("./src/aiScoring");
const { recommend } = require("./src/recommendations");
const { cleanInboundEmail } = require("./src/emailParse");
const slack = require("./src/integrations/slack");
const hubspot = require("./src/integrations/hubspot");
const campaignControls = require("./src/campaignControls");
const extractor = require("./src/extractor");
const { buildThread } = require("./src/leadThread");
const { scheduleCallbackFromExtraction } = require("./src/callbackScheduler");
const sendTimeOptimizer = require("./src/sendTimeOptimizer");
const autoPause = require("./src/autoPause");
const { withDbLock } = require("./src/dbLock");
const router = require("./src/router");
const { generateFromUrl } = require("./src/urlCampaignGenerator");
const leadDedupe = require("./src/leadDedupe");
const replyAttribution = require("./src/replyAttribution");
const { searchLeads } = require("./src/leadSearch");
const segments = require("./src/segments");
const bulkLeadActions = require("./src/bulkLeadActions");
const campaignTemplates = require("./src/campaignTemplates");

const PORT = Number(process.env.PORT || 4177);
const ROOT = __dirname;
const DATA_DIR = path.join(ROOT, "data");
const DB_FILE = path.join(DATA_DIR, "crm.json");
const PUBLIC_DIR = path.join(ROOT, "public");
const MAX_JSON_BYTES = Number(process.env.MAX_JSON_BYTES || 1024 * 1024);
const MAX_CSV_BYTES = Number(process.env.MAX_CSV_BYTES || 8 * 1024 * 1024);
let convexClient = null;
let convexApi = null;
let lastQueueTick = { ranAt: null, processed: 0, syncedCalls: 0, error: "" };
let queueTickRunning = false;
const PUBLIC_API_PATHS = new Set([
  "/api/health",
  "/api/retell-webhook",
  "/api/sms-webhook/twilio",
  "/api/sms-webhook/telnyx",
  "/api/email-webhook/sendgrid",
  "/api/events"
]);

// Tracking endpoints are PUBLIC by URL prefix - the recipient's browser
// loads them with no auth (and shouldn't have any). Treated specially in
// the auth check below.
const PUBLIC_API_PREFIXES = ["/api/track/open/", "/api/track/click/"];
const PUBLIC_API_ROUTES = new Set([
  "POST /api/campaigns/preview",
  "POST /api/campaigns/step-generate"
]);

loadEnv();
// On serverless platforms (ex: Vercel), the code filesystem can be read-only.
// We use Convex as the primary store there and avoid creating local files.
if (!process.env.VERCEL) ensureDataFile();

async function getConvex() {
  if (!process.env.CONVEX_URL) return null;
  if (convexClient && convexApi) return { client: convexClient, api: convexApi };
  const { ConvexHttpClient } = await import("convex/browser");
  const generated = await import("./convex/_generated/api.js");
  convexClient = new ConvexHttpClient(process.env.CONVEX_URL);
  convexApi = generated.api;
  return { client: convexClient, api: convexApi };
}

function loadEnv(overwrite = false) {
  const envPath = path.join(ROOT, ".env");
  if (!existsSync(envPath)) return;
  const text = readFileSync(envPath, "utf8");
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq === -1) continue;
    const key = trimmed.slice(0, eq).trim();
    const rawValue = trimmed.slice(eq + 1).trim();
    const value = rawValue.replace(/^['"]|['"]$/g, "");
    if (overwrite || !process.env[key]) process.env[key] = value;
  }
}

async function saveEnvSettings(settings) {
  const envPath = path.join(ROOT, ".env");
  // Preserve existing file contents (including comments + ordering + any
  // env vars added since this code was written). We update the keys the
  // operator changed and rewrite. Previous version had a hardcoded list
  // that silently dropped any var not in it - the bug.
  const lines = [];
  const seenKeys = new Set();
  const incoming = settings && typeof settings === "object" ? settings : {};

  if (existsSync(envPath)) {
    const text = readFileSync(envPath, "utf8");
    for (const rawLine of text.split(/\r?\n/)) {
      const trimmed = rawLine.trim();
      if (!trimmed || trimmed.startsWith("#")) {
        lines.push(rawLine);
        continue;
      }
      const eq = trimmed.indexOf("=");
      if (eq === -1) { lines.push(rawLine); continue; }
      const key = trimmed.slice(0, eq).trim();
      seenKeys.add(key);
      if (Object.prototype.hasOwnProperty.call(incoming, key)) {
        const value = String(incoming[key] == null ? "" : incoming[key]).trim();
        lines.push(`${key}=${value}`);
        if (value) process.env[key] = value;
        else delete process.env[key];
      } else {
        lines.push(rawLine);
      }
    }
  }

  // Append any keys present in the incoming patch that weren't in the file.
  for (const [key, raw] of Object.entries(incoming)) {
    if (seenKeys.has(key)) continue;
    if (!/^[A-Z][A-Z0-9_]*$/.test(key)) continue; // ignore non-env-shaped keys
    const value = String(raw == null ? "" : raw).trim();
    lines.push(`${key}=${value}`);
    if (value) process.env[key] = value;
    else delete process.env[key];
  }

  await fs.writeFile(envPath, lines.join("\n").replace(/\n+$/, "") + "\n");
  return getSettingsSummary();
}

function getSettingsSummary() {
  return {
    status: providerStatus(),
    configured: Object.fromEntries(ENV_KEYS.map((key) => [key, Boolean(String(process.env[key] || "").trim())])),
    publicValues: {
      EMAIL_FROM: process.env.EMAIL_FROM || "",
      TELNYX_FROM_NUMBER: process.env.TELNYX_FROM_NUMBER || "",
      TWILIO_FROM_NUMBER: process.env.TWILIO_FROM_NUMBER || "",
      RETELL_FROM_NUMBER: process.env.RETELL_FROM_NUMBER || "",
      RETELL_AGENT_ID: process.env.RETELL_AGENT_ID || "",
      CONVEX_URL: process.env.CONVEX_URL || ""
    }
  };
}

function ensureDataFile() {
  if (!existsSync(DATA_DIR)) mkdirSync(DATA_DIR, { recursive: true });
  if (!existsSync(DB_FILE)) {
    const seed = {
      campaigns: [],
      leads: [],
      activities: [],
      createdAt: new Date().toISOString()
    };
    require("fs").writeFileSync(DB_FILE, JSON.stringify(seed, null, 2));
  }
}

async function readDb() {
  if (process.env.CONVEX_URL && process.env.VERCEL) {
    const convex = await getConvex();
    if (!convex) return { campaigns: [], leads: [], activities: [], createdAt: new Date().toISOString() };
    const dump = await convex.client.query(convex.api.crm.dump, {});
    const leads = (dump.leads || []).map((doc) => ({
      id: doc.localId,
      name: doc.name,
      company: doc.company,
      email: doc.email,
      phone: doc.phone,
      stage: doc.stage,
      score: doc.score,
      source: doc.source || "",
      owner: doc.owner || "",
      tags: doc.tags || [],
      nextAction: doc.nextAction,
      notes: doc.notes,
      lastTouch: doc.lastTouch || "",
      updatedAt: doc.updatedAt || ""
    }));
    const campaigns = (dump.campaigns || []).map((doc) => ({
      id: doc.localId,
      name: doc.name,
      goal: doc.goal,
      tone: doc.tone,
      summary: doc.summary,
      generatedBy: doc.generatedBy || "",
      steps: Array.isArray(doc.steps) ? doc.steps.map((s) => ({
        channel: s.channel,
        title: s.title,
        when: s.when,
        delayMinutes: s.delayMinutes,
        body: s.body,
        subject: s.subject || "",
        html: s.html || ""
      })) : [],
      status: doc.status,
      description: doc.description,
      audience: doc.audience,
      offer: doc.offer,
      retellAgentId: doc.retellAgentId || "",
      createdAt: doc.createdAt,
      updatedAt: doc.updatedAt || ""
    }));
    const activities = (dump.activities || []).map((doc) => ({
      id: doc.localId,
      campaignId: doc.campaignId || null,
      leadId: doc.leadId || null,
      channel: doc.channel,
      title: doc.title,
      body: doc.body,
      subject: doc.subject || "",
      html: doc.html || "",
      scheduledFor: doc.scheduledFor,
      dueAt: doc.dueAt || "",
      status: doc.status,
      provider: doc.provider,
      providerId: doc.providerId || null,
      detail: doc.detail,
      attempts: doc.attempts || 0,
      createdAt: doc.createdAt,
      updatedAt: doc.updatedAt || ""
    }));
    return { campaigns, leads, activities, createdAt: new Date().toISOString() };
  }

  const text = await fs.readFile(DB_FILE, "utf8");
  return JSON.parse(text);
}

async function writeDb(db) {
  if (process.env.CONVEX_URL && process.env.VERCEL) {
    await syncDbToConvex(db);
    return;
  }
  await fs.writeFile(DB_FILE, JSON.stringify(db, null, 2));
}

function cleanOptional(value) {
  const text = String(value || "").trim();
  return text || undefined;
}

function convexLead(lead) {
  return {
    localId: lead.id,
    name: lead.name || "",
    company: lead.company || "",
    email: lead.email || "",
    phone: lead.phone || "",
    stage: lead.stage || "New",
    score: Number(lead.score || 0),
    source: cleanOptional(lead.source),
    owner: cleanOptional(lead.owner),
    tags: Array.isArray(lead.tags) ? lead.tags : [],
    nextAction: lead.nextAction || "",
    notes: lead.notes || "",
    lastTouch: cleanOptional(lead.lastTouch),
    updatedAt: new Date().toISOString()
  };
}

function convexCampaign(campaign) {
  return {
    localId: campaign.id,
    name: campaign.name || "",
    goal: campaign.goal || "",
    tone: campaign.tone || "",
    summary: campaign.summary || "",
    generatedBy: cleanOptional(campaign.generatedBy),
    steps: Array.isArray(campaign.steps) ? campaign.steps.map((step) => ({
      channel: String(step.channel || "").trim(),
      title: String(step.title || "").trim(),
      when: String(step.when || "").trim(),
      delayMinutes: Number(step.delayMinutes || 0),
      body: String(step.body || ""),
      subject: cleanOptional(step.subject),
      html: cleanOptional(step.html)
    })) : [],
    status: campaign.status || "",
    description: campaign.description || "",
    audience: campaign.audience || "",
    offer: campaign.offer || "",
    retellAgentId: cleanOptional(campaign.retellAgentId),
    createdAt: campaign.createdAt || new Date().toISOString(),
    updatedAt: new Date().toISOString()
  };
}

function convexActivity(activity) {
  return {
    localId: activity.id,
    campaignId: cleanOptional(activity.campaignId),
    leadId: cleanOptional(activity.leadId),
    channel: activity.channel || "",
    title: activity.title || "",
    body: activity.body || "",
    subject: cleanOptional(activity.subject),
    html: cleanOptional(activity.html),
    scheduledFor: activity.scheduledFor || "",
    dueAt: cleanOptional(activity.dueAt),
    status: activity.status || "",
    provider: activity.provider || "",
    providerId: cleanOptional(activity.providerId),
    detail: activity.detail || "",
    attempts: Number(activity.attempts || 0),
    createdAt: activity.createdAt || new Date().toISOString(),
    updatedAt: new Date().toISOString()
  };
}

// Cheap content fingerprint per record. Comparing fingerprints lets us push
// only records that changed since the last sync instead of full-table
// upserts on every save.
function fingerprint(obj) {
  // Skip volatile fields that change without semantic value: lastSyncAt etc.
  const json = JSON.stringify(obj, (key, value) => {
    if (key === "lastSyncAt") return undefined;
    return value;
  });
  return crypto.createHash("sha1").update(json).digest("hex");
}

async function syncDbToConvex(db) {
  const convex = await getConvex();
  if (!convex) return { enabled: false, leads: 0, campaigns: 0, activities: 0 };

  // Persisted on the db so we survive restarts. Without this we'd resync
  // everything on every restart.
  if (!db.lastSyncedHashes || typeof db.lastSyncedHashes !== "object") {
    db.lastSyncedHashes = { leads: {}, campaigns: {}, activities: {} };
  }
  const seen = { leads: 0, campaigns: 0, activities: 0 };
  const skipped = { leads: 0, campaigns: 0, activities: 0 };

  for (const lead of db.leads || []) {
    const mapped = convexLead(lead);
    const hash = fingerprint(mapped);
    if (db.lastSyncedHashes.leads[lead.id] === hash) { skipped.leads += 1; continue; }
    await convex.client.mutation(convex.api.crm.upsertLead, mapped);
    db.lastSyncedHashes.leads[lead.id] = hash;
    seen.leads += 1;
  }
  for (const campaign of db.campaigns || []) {
    const mapped = convexCampaign(campaign);
    const hash = fingerprint(mapped);
    if (db.lastSyncedHashes.campaigns[campaign.id] === hash) { skipped.campaigns += 1; continue; }
    await convex.client.mutation(convex.api.crm.upsertCampaign, mapped);
    db.lastSyncedHashes.campaigns[campaign.id] = hash;
    seen.campaigns += 1;
  }
  for (const activity of db.activities || []) {
    const mapped = convexActivity(activity);
    const hash = fingerprint(mapped);
    if (db.lastSyncedHashes.activities[activity.id] === hash) { skipped.activities += 1; continue; }
    await convex.client.mutation(convex.api.crm.upsertActivity, mapped);
    db.lastSyncedHashes.activities[activity.id] = hash;
    seen.activities += 1;
  }
  return { enabled: true, leads: seen.leads, campaigns: seen.campaigns, activities: seen.activities, skipped };
}

async function getConvexCounts() {
  const convex = await getConvex();
  if (!convex) return { enabled: false };
  const counts = await convex.client.query(convex.api.crm.counts, {});
  return { enabled: true, ...counts };
}

async function writeDbAndSync(db) {
  if (process.env.CONVEX_URL && process.env.VERCEL) {
    // Serverless: Convex is the primary store; do not write local files.
    await syncDbToConvex(db);
    return;
  }
  // Stamp the sync attempt timestamp BEFORE the write so we don't have to
  // write the file twice (the previous version did write -> sync -> write).
  // syncDbToConvex mutates db.lastSyncedHashes in place; we'll capture the
  // result and store a single durable record before persisting.
  const startedAt = new Date().toISOString();
  let syncOutcome = null;
  let syncError = null;
  try {
    syncOutcome = await syncDbToConvex(db);
  } catch (error) {
    syncError = error;
  }
  db.lastConvexSync = syncError
    ? { enabled: true, error: syncError.message, syncedAt: startedAt }
    : { ...syncOutcome, syncedAt: startedAt };
  await writeDb(db);
}

function id(prefix) {
  // crypto.randomUUID is collision-safe; the old Date.now+Math.random had
  // a ~36^6 collision space which fails in tight bursts (two activities in
  // the same ms). Strip the dashes for a more compact id format.
  return `${prefix}_${crypto.randomUUID().replace(/-/g, "")}`;
}

function json(res, status, payload) {
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store"
  });
  res.end(JSON.stringify(payload, null, 2));
}

async function readLimited(req, maxBytes) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > maxBytes) {
      const err = new Error(`Request body exceeds ${maxBytes} bytes.`);
      err.statusCode = 413;
      throw err;
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function body(req) {
  const raw = (await readLimited(req, MAX_JSON_BYTES)).toString("utf8");
  if (!raw) return {};
  try {
    return JSON.parse(raw);
  } catch {
    const err = new Error("Request body must be valid JSON.");
    err.statusCode = 400;
    throw err;
  }
}

async function rawBody(req, maxBytes = MAX_CSV_BYTES) {
  return (await readLimited(req, maxBytes)).toString("utf8");
}

function timingSafeEqualStr(a, b) {
  const ab = Buffer.from(String(a || ""), "utf8");
  const bb = Buffer.from(String(b || ""), "utf8");
  if (ab.length !== bb.length) return false;
  return crypto.timingSafeEqual(ab, bb);
}

function checkApiAuth(req, url) {
  const token = String(process.env.API_AUTH_TOKEN || "").trim();
  if (!token) return true; // auth disabled when no token configured
  if (PUBLIC_API_PATHS.has(url.pathname)) return true;
  if (PUBLIC_API_PREFIXES.some((p) => url.pathname.startsWith(p))) return true;
  if (PUBLIC_API_ROUTES.has(`${req.method} ${url.pathname}`)) return true;
  const header = String(req.headers["authorization"] || "");
  const match = header.match(/^Bearer\s+(.+)$/i);
  if (!match) return false;
  return timingSafeEqualStr(match[1].trim(), token);
}

function normalizePhone(value) {
  return String(value || "").replace(/[^\d+]/g, "");
}

function findLeadByPhone(leads, phone) {
  const target = normalizePhone(phone);
  if (!target) return -1;
  return leads.findIndex((lead) => normalizePhone(lead.phone) === target);
}

function verifyTwilioSignature(req, fullUrl, params) {
  const token = String(process.env.TWILIO_AUTH_TOKEN || "").trim();
  if (!token) return true; // skip when not configured
  const sig = String(req.headers["x-twilio-signature"] || "").trim();
  if (!sig) return false;
  const sortedKeys = Object.keys(params).sort();
  const data = sortedKeys.reduce((acc, key) => acc + key + params[key], fullUrl);
  const expected = crypto.createHmac("sha1", token).update(data).digest("base64");
  try {
    return crypto.timingSafeEqual(Buffer.from(sig, "utf8"), Buffer.from(expected, "utf8"));
  } catch {
    return false;
  }
}

function verifyTelnyxSecret(url) {
  const expected = String(process.env.TELNYX_INBOUND_SECRET || "").trim();
  if (!expected) return true;
  const provided = String(url.searchParams.get("secret") || "").trim();
  return timingSafeEqualStr(provided, expected);
}

function parseFormBody(text) {
  const out = {};
  const params = new URLSearchParams(text || "");
  for (const [key, value] of params) out[key] = value;
  return out;
}

async function applyReplyToLead({ db, lead, channel, text, providerId, fromNumber, useAi = true, inboundSubject = "", replyToActivityId = null }) {
  const campaign = lead && lead.id
    ? db.campaigns.find((c) => db.activities.some((a) => a.leadId === lead.id && a.campaignId === c.id))
    : null;
  const classification = useAi
    ? await classifyReplyWithAi(text, { campaign, lead })
    : classifyReply(text);
  const now = new Date().toISOString();
  if (lead) {
    lead.repliedAt = now;
    sendTimeOptimizer.recordReply(lead, now);
    lead.lastTouch = now;
    lead.replySentiment = classification.intent;
    lead.replyChannel = channel;
    if (classification.intent === "opt_out") {
      lead.optedOut = true;
      lead.optedOutAt = now;
      lead.stage = "Opted out";
      lead.nextAction = "Suppressed - do not contact";
    } else if (classification.intent === "interested") {
      lead.stage = "Hot lead";
      lead.nextAction = "Rep follow-up - lead replied YES";
    } else if (classification.intent === "declined") {
      lead.stage = "Declined";
      lead.nextAction = "Pause sequence - lead declined";
    } else {
      lead.stage = lead.stage === "Opted out" ? lead.stage : "Replied";
      lead.nextAction = "Review reply - human triage";
    }
  }

  let pausedCount = 0;
  if (lead && (classification.intent === "opt_out" || classification.intent === "interested" || classification.intent === "declined")) {
    const pausedStatus = classification.intent === "opt_out" ? "paused_optout"
      : classification.intent === "interested" ? "paused_replied_interested"
      : "paused_replied_declined";
    const pauseReason = classification.intent === "opt_out"
      ? "Lead opted out via reply. Sequence suppressed."
      : classification.intent === "interested"
      ? "Lead replied positively. Pausing automated touches for human follow-up."
      : "Lead declined. Pausing remaining touches.";
    for (const activity of db.activities) {
      if (activity.leadId !== lead.id) continue;
      if (!["queued", "waiting_email", "paused_call_not_connected"].includes(activity.status)) continue;
      activity.status = pausedStatus;
      activity.detail = pauseReason;
      activity.updatedAt = now;
      pausedCount += 1;
    }
  }

  db.activities.unshift({
    id: id("act"),
    campaignId: null,
    leadId: lead ? lead.id : null,
    channel,
    title: `Inbound ${channel} reply${lead ? "" : " (no matching lead)"}`,
    body: String(text || ""),
    scheduledFor: "inbound",
    status: "received",
    provider: channel === "sms" ? (providerId && providerId.startsWith("SM") ? "twilio" : "telnyx") : "retell",
    providerId: providerId || null,
    replyToActivityId: replyToActivityId || null,
    detail: `Classified as ${classification.intent} (${classification.confidence}). ${classification.reason}.${pausedCount ? ` Paused ${pausedCount} queued activities.` : ""}${replyToActivityId ? ` Attributed to ${replyToActivityId}.` : ""}${fromNumber ? ` From: ${fromNumber}.` : ""}`,
    createdAt: now
  });

  // Information extraction from the inbound message. Pulls structured facts
  // (email/phone/title/timezone/budget/objections/etc) and folds them into
  // the lead record. Regex always runs; AI runs when EXTRACT_FACTS_AI=1.
  // Skip on opt_out - we don't enrich a lead we're suppressing.
  if (lead && classification.intent !== "opt_out") {
    try {
      const ctx = { lead, history: aiResponder.recentConversation(db, lead.id) };
      const extraction = await extractor.extract(text, ctx);
      const merged = extractor.mergeIntoLead(lead, extraction);
      if (merged.changedFields.length || Object.keys(merged.appendedLists).length) {
        const parts = [];
        if (merged.changedFields.length) parts.push(`set ${merged.changedFields.join(", ")}`);
        for (const [k, n] of Object.entries(merged.appendedLists)) parts.push(`+${n} ${k}`);
        db.activities.unshift({
          id: id("act"),
          campaignId: null,
          leadId: lead.id,
          channel,
          title: `Lead enriched from ${channel}`,
          body: extraction.summary || "",
          scheduledFor: "auto",
          status: "log",
          provider: "extractor",
          providerId: null,
          detail: parts.join(" | "),
          createdAt: new Date().toISOString()
        });
      }

      // If the lead asked for a specific callback time, queue a call.
      const callback = scheduleCallbackFromExtraction(db, lead, extraction);
      if (callback.queued) {
        db.activities.unshift({
          id: id("act"),
          campaignId: null,
          leadId: lead.id,
          channel: "call",
          title: "Callback scheduled",
          body: `Auto-queued call for ${callback.dueAt}`,
          scheduledFor: "auto",
          status: "log",
          provider: "callback_log",
          providerId: callback.activityId,
          detail: `Lead requested a callback. Activity ${callback.activityId} queued for ${callback.dueAt}.`,
          createdAt: new Date().toISOString()
        });
        sse.broadcast("callback.scheduled", { leadId: lead.id, dueAt: callback.dueAt, activityId: callback.activityId });
      }
    } catch (error) {
      console.error("extractor failed", error.message);
    }
  }

  // Auto-responder: opt-out confirmation. SMS for TCPA, email when the lead
  // unsubscribes via email (CAN-SPAM doesn't require it but it's polite and
  // closes the loop in the recipient's inbox).
  if (lead && classification.intent === "opt_out" && process.env.OPTOUT_AUTORESPONSE !== "0") {
    if (channel === "sms") {
      try {
        const confirmText = process.env.OPTOUT_CONFIRMATION_TEXT
          || "You're unsubscribed and won't receive further messages. Reply HELP for help.";
        const r = await sendSms({
          campaign: { name: "TCPA confirmation", goal: "", tone: "" },
          lead,
          step: { channel: "sms", body: confirmText, title: "Opt-out confirmation" }
        });
        db.activities.unshift({
          id: id("act"), campaignId: null, leadId: lead.id, channel: "sms",
          title: "Opt-out confirmation", body: confirmText, scheduledFor: "auto",
          status: r.status || "sent", provider: r.provider || "auto", providerId: r.id || null,
          detail: r.detail || "Opt-out confirmation sent.", createdAt: new Date().toISOString()
        });
      } catch (error) {
        console.error("opt-out SMS confirmation failed", error.message);
      }
    } else if (channel === "email" && lead.email) {
      try {
        const subject = process.env.OPTOUT_EMAIL_SUBJECT || "You've been unsubscribed";
        const confirmText = process.env.OPTOUT_EMAIL_TEXT
          || "Confirmed - you've been unsubscribed and won't receive further messages from us. Reply if you change your mind.";
        const r = await sendEmail({
          campaign: { name: "Unsubscribe confirmation", goal: "", tone: "" },
          lead,
          step: { channel: "email", subject, body: confirmText, title: "Opt-out confirmation" }
        });
        db.activities.unshift({
          id: id("act"), campaignId: null, leadId: lead.id, channel: "email",
          title: "Opt-out confirmation", body: confirmText, subject, scheduledFor: "auto",
          status: r.status || "sent", provider: r.provider || "auto", providerId: r.id || null,
          detail: r.detail || "Unsubscribe confirmation emailed.", createdAt: new Date().toISOString()
        });
      } catch (error) {
        console.error("opt-out email confirmation failed", error.message);
      }
    }
  }

  // Conditional branching: queue the campaign-defined branch for this intent.
  // Only fires for interested/declined; opt_out always suppresses, unknown waits for human.
  let branchEnqueued = 0;
  if (lead && (classification.intent === "interested" || classification.intent === "declined")) {
    const branchResult = enqueueBranch(db, lead, classification.intent);
    branchEnqueued = branchResult.enqueued;
    if (branchEnqueued > 0) {
      lead.nextAction = `Branch '${branchResult.branchName}' running (${branchEnqueued} touches)`;
    }
  }

  // Multi-turn AI auto-responder: only on "unknown" intents, only if enabled.
  // Branching already handled the structured intents above.
  let aiAction = "skipped";
  let aiReason = classification.intent === "unknown" ? "" : `intent=${classification.intent} routed to branching`;
  if (lead && classification.intent === "unknown" && (channel === "sms" || channel === "email")) {
    try {
      const campaign = findCampaignForLead(db, lead);
      const aiResult = await aiResponder.maybeRespond({
        db, lead, campaign, channel, replyText: text, sendSms, sendEmail, inboundSubject
      });
      aiAction = aiResult.action;
      aiReason = aiResult.reason || "";
      if (aiResult.action === "send" && aiResult.message) {
        db.activities.unshift({
          id: id("act"),
          campaignId: campaign ? campaign.id : null,
          leadId: lead.id,
          channel,
          title: aiResult.subject || "AI auto-response",
          body: aiResult.message,
          subject: aiResult.subject || "",
          scheduledFor: "auto",
          status: aiResult.sendStatus || "sent",
          provider: "ai_responder",
          providerId: aiResult.providerId || null,
          detail: `AI replied. ${aiResult.reason || ""}`.trim(),
          createdAt: new Date().toISOString()
        });
        lead.nextAction = "AI conversation in progress - monitor";
      } else if (aiResult.action === "handoff") {
        lead.nextAction = `AI handoff: ${aiResult.reason || "see timeline"}`;
      }
    } catch (error) {
      console.error("ai responder failed", error.message);
      aiAction = "error";
      aiReason = error.message;
    }
  }
  // Always log the AI decision for observability - even skips/handoffs/silents.
  // Without this, debugging "why didn't AI reply?" is invisible.
  if (lead && (classification.intent === "unknown" || aiAction !== "skipped")) {
    db.activities.unshift({
      id: id("act"),
      campaignId: null,
      leadId: lead.id,
      channel,
      title: `AI responder: ${aiAction}`,
      body: aiReason,
      scheduledFor: "auto",
      status: "log",
      provider: "ai_responder_log",
      providerId: null,
      detail: `Inbound classified as '${classification.intent}'. AI action: ${aiAction}. ${aiReason}`,
      createdAt: new Date().toISOString()
    });
  }

  // Re-score the lead from updated activity log.
  if (lead) lead.score = computeLeadScore(lead, db.activities);

  // Optional AI qualitative scoring (stage + intent labels).
  if (lead && aiScoring.isEnabled()) {
    try { await aiScoring.applyAiScore(lead, db.activities); }
    catch (error) { console.error("ai scoring failed", error.message); }
  }

  // Real-time push for any connected UIs.
  sse.broadcast("reply.received", {
    leadId: lead ? lead.id : null,
    intent: classification.intent,
    channel,
    pausedCount,
    branchEnqueued,
    aiAction
  });

  // Outbound webhook for integrators.
  if (lead) {
    const eventName = classification.intent === "opt_out" ? "lead.opted_out"
      : classification.intent === "interested" ? "lead.replied_interested"
      : classification.intent === "declined" ? "lead.replied_declined"
      : "lead.replied";
    emitEvent(eventName, {
      leadId: lead.id,
      channel,
      sentiment: classification.intent,
      confidence: classification.confidence,
      message: String(text || "").slice(0, 500),
      receivedAt: now
    }).catch(() => {});
  }

  // 3rd-party integrations (all env-gated, all best-effort, all swallowed).
  if (lead) {
    const campaign = findCampaignForLead(db, lead);
    // Slack: only ping for the meaningful intents.
    if (slack.isEnabled() && (classification.intent === "interested" || classification.intent === "opt_out" || classification.intent === "declined")) {
      slack.notifyReply({
        intent: classification.intent,
        channel,
        lead,
        campaign,
        message: text
      }).catch(() => {});
    }
    // HubSpot: upsert the contact + log a note for the reply event.
    if (hubspot.isEnabled() && lead.email) {
      hubspot.upsertContact(lead).catch(() => {});
      const summary = `[${classification.intent}] inbound ${channel}${campaign ? ` on campaign "${campaign.name}"` : ""}: ${String(text || "").slice(0, 400)}`;
      hubspot.logEngagement(lead, summary).catch(() => {});
    }
  }

  return { classification, pausedCount, branchEnqueued, aiAction };
}

function verifyRetellSignature(req, rawBuf) {
  const secret = String(process.env.RETELL_WEBHOOK_SECRET || "").trim();
  if (!secret) return true; // verification disabled when no secret configured
  const sig = String(req.headers["x-retell-signature"] || req.headers["retell-signature"] || "").trim();
  if (!sig) return false;
  const expected = crypto.createHmac("sha256", secret).update(rawBuf).digest("hex");
  const sigClean = sig.replace(/^sha256=/i, "");
  try {
    return crypto.timingSafeEqual(Buffer.from(sigClean, "hex"), Buffer.from(expected, "hex"));
  } catch {
    return false;
  }
}

function parseCsv(text) {
  const rows = [];
  let row = [];
  let cell = "";
  let quoted = false;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    const next = text[index + 1];
    if (char === '"' && quoted && next === '"') {
      cell += '"';
      index += 1;
    } else if (char === '"') {
      quoted = !quoted;
    } else if (char === "," && !quoted) {
      row.push(cell.trim());
      cell = "";
    } else if ((char === "\n" || char === "\r") && !quoted) {
      if (char === "\r" && next === "\n") index += 1;
      row.push(cell.trim());
      if (row.some(Boolean)) rows.push(row);
      row = [];
      cell = "";
    } else {
      cell += char;
    }
  }
  row.push(cell.trim());
  if (row.some(Boolean)) rows.push(row);
  return rows;
}

function normalizeHeader(value) {
  return String(value || "").toLowerCase().replace(/[^a-z0-9]/g, "");
}

function headerIndex(headers, names) {
  const normalized = headers.map(normalizeHeader);
  return normalized.findIndex((header) => names.includes(header));
}

function csvRowsToLeads(rows) {
  if (rows.length < 2) return [];
  const headers = rows[0];
  const indexes = {
    name: headerIndex(headers, ["name", "fullname", "leadname", "contact", "contactname"]),
    company: headerIndex(headers, ["company", "business", "organization", "org"]),
    email: headerIndex(headers, ["email", "emailaddress", "mail"]),
    phone: headerIndex(headers, ["phone", "phonenumber", "mobile", "cell", "telephone"])
  };
  return rows.slice(1).map((row, index) => normalizeLead({
    name: indexes.name >= 0 ? row[indexes.name] : `Lead ${index + 1}`,
    company: indexes.company >= 0 ? row[indexes.company] : "",
    email: indexes.email >= 0 ? row[indexes.email] : "",
    phone: indexes.phone >= 0 ? row[indexes.phone] : ""
  }, index)).filter((lead) => lead.name || lead.company || lead.email || lead.phone);
}

function normalizeLead(input, index) {
  const name = String(input.name || `Lead ${index + 1}`).trim();
  const company = String(input.company || "Unknown company").trim();
  return {
    id: input.id || id("lead"),
    name,
    company,
    email: String(input.email || "").trim(),
    phone: String(input.phone || "").trim(),
    stage: input.stage || "New",
    score: Number(input.score || 50),
    source: String(input.source || "").trim(),
    owner: String(input.owner || "").trim(),
    tags: Array.isArray(input.tags) ? input.tags : String(input.tags || "").split(",").map((tag) => tag.trim()).filter(Boolean),
    lastTouch: null,
    nextAction: "Awaiting campaign",
    notes: input.notes || ""
  };
}

function leadSnapshot(lead) {
  return {
    id: lead.id,
    name: lead.name || "",
    company: lead.company || "",
    email: lead.email || "",
    phone: lead.phone || "",
    stage: lead.stage || "New",
    score: Number(lead.score || 0),
    source: lead.source || "",
    owner: lead.owner || "",
    tags: Array.isArray(lead.tags) ? lead.tags : [],
    nextAction: lead.nextAction || "",
    notes: lead.notes || "",
    lastTouch: lead.lastTouch || ""
  };
}

function findLeadIndex(leads, lead) {
  return leads.findIndex((item) => {
    if (lead.email && item.email && item.email.toLowerCase() === lead.email.toLowerCase()) return true;
    if (lead.phone && item.phone && item.phone === lead.phone) return true;
    return false;
  });
}

function dueDateForStep(startedAt, step, campaign = null, lead = null) {
  const delay = Number.isFinite(Number(step.delayMinutes)) ? Number(step.delayMinutes) : 0;
  let target = new Date(new Date(startedAt).getTime() + delay * 60 * 1000).toISOString();
  // Send-time optimization: shift toward the lead's preferred reply hour
  // BEFORE applying quiet hours (so quiet hours can still bump it later
  // if the preferred hour happens to fall in a quiet window).
  if (lead) target = sendTimeOptimizer.optimize(target, lead);
  return campaign ? adjustForSchedule(target, campaign) : target;
}

const RETRY_DELAYS_MIN = [5, 30, 180]; // 5min, 30min, 3hr

function applyRetryBackoff(activity, campaign) {
  const attempt = Number(activity.attempts || 0);
  if (attempt >= RETRY_DELAYS_MIN.length) {
    activity.status = "failed_permanent";
    activity.detail = `Giving up after ${attempt} attempts. ${activity.detail || ""}`.trim();
    return false;
  }
  const minutes = RETRY_DELAYS_MIN[Math.min(attempt - 1, RETRY_DELAYS_MIN.length - 1)] ?? RETRY_DELAYS_MIN[0];
  const next = new Date(Date.now() + minutes * 60 * 1000).toISOString();
  activity.dueAt = campaign ? adjustForSchedule(next, campaign) : next;
  activity.status = "queued";
  activity.detail = `Retrying in ~${minutes} min (attempt ${attempt}/${RETRY_DELAYS_MIN.length}). ${activity.detail || ""}`.trim();
  return true;
}

function isDue(iso) {
  return new Date(iso).getTime() <= Date.now();
}

async function executeActivity(activity, db, campaign, lead, selectedAgentId) {
  if (lead && lead.optedOut) {
    return {
      status: "paused_optout",
      provider: "crm",
      id: null,
      detail: "Lead opted out. All future touches are suppressed."
    };
  }
  if (campaign && campaign.status === "paused") {
    return {
      status: "paused_campaign",
      provider: "crm",
      id: null,
      detail: "Campaign is paused. Resume to continue."
    };
  }
  const step = {
    channel: activity.channel,
    title: activity.title,
    when: activity.scheduledFor,
    body: activity.body,
    subject: activity.subject || "",
    html: activity.html || "",
    // For email tracking: providerClients.sendEmail uses this to inject the
    // open pixel + wrap links pointing back at /api/track/open|click.
    activityId: activity.id
  };
  if (activity.channel === "email" && !lead.email) {
    return {
      status: "waiting_email",
      provider: "crm",
      id: null,
      detail: "Email follow-up is queued until the AI call captures or confirms an email address."
    };
  }
  // Optional per-touch personalization (env-gated, AI-key-required, never blocks the send).
  if (
    process.env.PERSONALIZE_ON_SEND === "1" &&
    process.env.ANTHROPIC_API_KEY &&
    activity.channel !== "call" // call scripts are passed through Retell dynamic vars; don't double-rewrite
  ) {
    try {
      const rewritten = await rewriteActivityWithClaude({
        channel: activity.channel,
        title: activity.title,
        body: step.body,
        campaign,
        lead
      });
      step.body = rewritten.body || step.body;
      step.subject = rewritten.subject || step.subject;
      step.html = rewritten.html || step.html;
    } catch {
      // Personalization is best-effort; fall through with the original copy.
    }
  }
  let result;
  if (activity.channel === "email") result = await sendEmail({ campaign, lead, step });
  if (activity.channel === "sms") result = await sendSms({ campaign, lead, step });
  if (activity.channel === "call") result = await startAiCall({ campaign, lead, step }, selectedAgentId);
  return result || { status: "blocked", provider: "crm", detail: "Unknown channel." };
}

function editableActivity(activity) {
  return ["queued", "waiting_email", "paused_call_not_connected", "failed", "blocked"].includes(activity.status);
}

function activitySnapshot(activity) {
  return {
    id: activity.id,
    campaignId: activity.campaignId,
    leadId: activity.leadId,
    channel: activity.channel,
    title: activity.title,
    scheduledFor: activity.scheduledFor,
    dueAt: activity.dueAt || "",
    status: activity.status,
    provider: activity.provider,
    subject: activity.subject || "",
    body: activity.body || "",
    html: activity.html || "",
    detail: activity.detail || ""
  };
}

async function processQueuedActivities(db = null) {
  const ownedDb = !db;
  const store = db || await readDb();
  let processed = 0;
  for (const activity of store.activities) {
    if (!["queued", "waiting_email"].includes(activity.status)) continue;
    if (!isDue(activity.dueAt || activity.createdAt)) continue;
    const campaign = store.campaigns.find((item) => item.id === activity.campaignId);
    const lead = store.leads.find((item) => item.id === activity.leadId);
    if (!campaign || !lead) continue;
    const result = await executeActivity(activity, store, campaign, lead, campaign.retellAgentId);
    activity.attempts = Number(activity.attempts || 0) + 1;
    activity.lastAttemptAt = new Date().toISOString();
    if (result.status === "failed") {
      activity.provider = result.provider;
      activity.providerId = result.id || activity.providerId || null;
      activity.detail = result.detail;
      applyRetryBackoff(activity, campaign);
    } else {
      activity.status = result.status;
      activity.provider = result.provider;
      activity.providerId = result.id || activity.providerId || null;
      activity.detail = result.detail;
    }
    if (result.agentId !== undefined) activity.agentUsed = result.agentId;
    if (result.agentSource !== undefined) activity.agentSource = result.agentSource;
    lead.lastTouch = activity.lastAttemptAt;
    lead.stage = result.status === "started" || result.status === "sent" ? "In sequence" : lead.stage;
    processed += 1;
  }
  if (ownedDb && processed) await writeDb(store);
  return processed;
}

async function syncRetellCallStatuses(db) {
  let synced = 0;
  for (const activity of db.activities) {
    if (activity.provider !== "retell" || !activity.providerId) continue;
    let call = null;
    if (["started", "registered", "ongoing"].includes(activity.status)) {
      const result = await getAiCall(activity.providerId);
      if (!result.ok || !result.call) continue;
      call = result.call;
      activity.status = call.call_status || activity.status;
      activity.detail = [
        `Retell status: ${call.call_status || "unknown"}.`,
        call.disconnection_reason ? `Reason: ${call.disconnection_reason}.` : "",
        call.from_number ? `From: ${call.from_number}.` : "",
        call.to_number ? `To: ${call.to_number}.` : "",
        call.call_analysis && call.call_analysis.call_summary ? `Summary: ${call.call_analysis.call_summary}` : ""
      ].filter(Boolean).join(" ");
      // Persist call artifacts so they survive the sync and the lead
      // history tab can play/read them later. All optional - Retell
      // populates these only after the call ends.
      if (call.recording_url) activity.recordingUrl = call.recording_url;
      if (call.public_log_url) activity.callLogUrl = call.public_log_url;
      if (call.transcript) activity.transcript = String(call.transcript).slice(0, 50_000);
      if (Array.isArray(call.transcript_object)) {
        // Compact form: [{role: "user"|"agent", text: "..."}]
        activity.transcriptTurns = call.transcript_object
          .map((t) => ({ role: t.role || t.speaker || "", text: String(t.content || t.text || "").slice(0, 4000) }))
          .filter((t) => t.text)
          .slice(0, 200);
      }
      if (call.call_analysis) {
        if (call.call_analysis.call_summary) activity.callSummary = String(call.call_analysis.call_summary).slice(0, 2000);
        if (call.call_analysis.user_sentiment) activity.userSentiment = String(call.call_analysis.user_sentiment);
        if (typeof call.call_analysis.call_successful === "boolean") activity.callSuccessful = call.call_analysis.call_successful;
        if (call.call_analysis.in_voicemail !== undefined) activity.inVoicemail = Boolean(call.call_analysis.in_voicemail);
      }
      if (call.start_timestamp) activity.callStartedAt = new Date(call.start_timestamp).toISOString();
      if (call.end_timestamp) activity.callEndedAt = new Date(call.end_timestamp).toISOString();
      if (call.start_timestamp && call.end_timestamp) {
        activity.callDurationMs = Math.max(0, Number(call.end_timestamp) - Number(call.start_timestamp));
      }
      if (call.disconnection_reason) activity.disconnectionReason = String(call.disconnection_reason);
    } else if (activity.status === "not_connected") {
      call = {
        call_status: "not_connected",
        disconnection_reason: activity.detail.match(/Reason:\s*([^.\s]+)/)?.[1] || "unknown"
      };
    } else {
      continue;
    }
    activity.lastSyncAt = new Date().toISOString();
    const lead = db.leads.find((item) => item.id === activity.leadId);
    if (lead) {
      lead.stage = call.call_status === "ended" ? "Call completed" : call.call_status === "not_connected" ? "Call not connected" : lead.stage;
      lead.nextAction = call.call_status === "not_connected" ? "Retry call or verify destination number" : lead.nextAction;
      lead.lastTouch = activity.lastSyncAt;
    }
    if (call.call_status === "not_connected") {
      for (const followup of db.activities) {
        if (followup.id === activity.id) continue;
        if (followup.campaignId !== activity.campaignId || followup.leadId !== activity.leadId) continue;
        if (!["queued", "waiting_email"].includes(followup.status)) continue;
        followup.status = "paused_call_not_connected";
        followup.detail = `Paused because the opening AI call did not connect. Retell reason: ${call.disconnection_reason || "unknown"}.`;
        followup.lastSyncAt = activity.lastSyncAt;
      }
    }
    synced += 1;
  }
  return synced;
}

function extractEmail(text) {
  const match = String(text || "").match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i);
  return match ? match[0] : "";
}

function validateCampaignSteps(steps) {
  if (!Array.isArray(steps)) return { ok: false, error: "campaign.steps must be an array." };
  if (steps.length < 3) return { ok: false, error: "campaign.steps must have at least 3 touches." };
  if (steps.length > 60) return { ok: false, error: "campaign.steps is too long (max 60)." };
  const normalized = [];
  for (const step of steps) {
    const channel = String(step.channel || "").trim();
    if (!["call", "sms", "email"].includes(channel)) return { ok: false, error: "Each step.channel must be call, sms, or email." };
    const delayMinutes = Number(step.delayMinutes);
    if (!Number.isFinite(delayMinutes) || delayMinutes < 0 || delayMinutes > 60 * 24 * 30) {
      return { ok: false, error: "Each step.delayMinutes must be a number between 0 and 43200." };
    }
    const title = String(step.title || "").trim() || `${channel.toUpperCase()} touch`;
    const when = String(step.when || "").trim() || (delayMinutes === 0 ? "Launch wave - immediately" : `+${delayMinutes} minutes`);
    const body = String(step.body || "").trim();
    if (!body) return { ok: false, error: "Each step.body is required." };
    const subject = String(step.subject || "").trim();
    const html = String(step.html || "").trim();
    normalized.push({ channel, title, when, delayMinutes, body, subject, html });
  }
  const firstWave = new Set(normalized.filter((s) => s.delayMinutes === 0).map((s) => s.channel));
  for (const required of ["call", "sms", "email"]) {
    if (!firstWave.has(required)) return { ok: false, error: "First wave must include call, sms, and email with delayMinutes 0." };
  }
  return { ok: true, steps: normalized.sort((a, b) => a.delayMinutes - b.delayMinutes) };
}

async function orchestrateCampaign(payload) {
  const db = await readDb();
  let campaign = null;
  if (payload.campaign && Array.isArray(payload.campaign.steps)) {
    const validated = validateCampaignSteps(payload.campaign.steps);
    if (!validated.ok) {
      const err = new Error(validated.error);
      err.statusCode = 400;
      throw err;
    }
    campaign = {
      name: String(payload.campaign.name || "Custom drip").trim() || "Custom drip",
      goal: String(payload.campaign.goal || "convert interest into a conversation").trim(),
      tone: String(payload.campaign.tone || "professional").trim(),
      summary: String(payload.campaign.summary || "Custom drip campaign.").trim(),
      generatedBy: "operator",
      steps: validated.steps
    };
  } else {
    campaign = await buildCampaign(payload.description || "", payload.audience || "", payload.offer || "");
  }
  const startedAt = new Date().toISOString();
  const campaignRecord = {
    ...campaign,
    id: id("cmp"),
    createdAt: startedAt,
    status: "running",
    description: payload.description || "",
    audience: payload.audience || "",
    offer: payload.offer || "",
    retellAgentId: payload.retellAgentId || ""
  };

  const incomingLeads = Array.isArray(payload.leads) ? payload.leads : [];
  if (!incomingLeads.length) {
    const err = new Error("Add at least one real lead before launching a campaign.");
    err.statusCode = 400;
    throw err;
  }

  const leads = incomingLeads.map(normalizeLead);
  const activities = [];

  for (const lead of leads) {
    const existingIndex = findLeadIndex(db.leads, lead);
    const mergedLead = existingIndex >= 0 ? { ...db.leads[existingIndex], ...lead } : lead;
    mergedLead.stage = "Queued";
    mergedLead.lastTouch = startedAt;
    mergedLead.nextAction = campaign.steps[0] ? campaign.steps[0].title : "Review response";

    for (let stepIndex = 0; stepIndex < campaign.steps.length; stepIndex += 1) {
      const baseStep = campaign.steps[stepIndex];
      const { step, variantIndex } = applyVariant(baseStep, mergedLead.id, `${campaignRecord.id}:${stepIndex}`);
      const dueAt = dueDateForStep(startedAt, step, campaignRecord, mergedLead);
      const activity = {
        id: id("act"),
        campaignId: campaignRecord.id,
        leadId: mergedLead.id,
        channel: step.channel,
        title: step.title,
        body: step.body,
        subject: step.subject || "",
        html: step.html || "",
        variantIndex,
        scheduledFor: step.when,
        dueAt,
        status: "queued",
        provider: "crm",
        providerId: null,
        detail: `Queued for ${step.when}.${variantIndex !== null ? ` Variant ${variantIndex + 1}.` : ""}`,
        attempts: 0,
        createdAt: startedAt
      };
      if (isDue(dueAt)) {
        const result = await executeActivity(activity, db, campaignRecord, mergedLead, payload.retellAgentId);
        activity.status = result.status;
        activity.provider = result.provider;
        activity.providerId = result.id || null;
        activity.detail = result.detail;
        activity.attempts = 1;
        activity.lastAttemptAt = new Date().toISOString();
        if (result.agentId !== undefined) activity.agentUsed = result.agentId;
        if (result.agentSource !== undefined) activity.agentSource = result.agentSource;
        if (result.status === "started" || result.status === "sent") mergedLead.stage = "In sequence";
      }
      activities.push(activity);
    }

    if (existingIndex >= 0) db.leads[existingIndex] = mergedLead;
    else db.leads.push(mergedLead);
  }

  db.campaigns.unshift(campaignRecord);
  db.activities.unshift(...activities);
  await writeDbAndSync(db);
  sse.broadcast("campaign.launched", { campaignId: campaignRecord.id, leads: leads.length, activities: activities.length });

  // Push contacts to HubSpot in the background. Best-effort; never blocks.
  if (hubspot.isEnabled()) {
    Promise.all(leads.filter((l) => l.email).map((l) => hubspot.upsertContact(l).catch(() => {}))).catch(() => {});
  }

  return {
    campaign: campaignRecord,
    leads,
    activities,
    status: providerStatus()
  };
}

async function startSingleCall(payload) {
  const db = await readDb();
  const lead = normalizeLead({
    name: payload.name || "Phone lead",
    company: payload.company || "Direct call",
    phone: payload.phone,
    email: payload.email || "",
    score: 75,
    notes: "Single AI call request"
  }, 0);

  if (!lead.phone) {
    const err = new Error("Phone number is required to start an AI call.");
    err.statusCode = 400;
    throw err;
  }

  const campaign = {
    id: id("cmp"),
    name: "Direct AI Call",
    goal: payload.goal || "start a helpful sales conversation",
    tone: "professional and concise",
    summary: "Single Retell AI call launched outside the full drip sequence.",
    steps: []
  };
  const step = {
    channel: "call",
    title: "Direct AI call",
    when: "Immediately",
    body: payload.script || "You are a professional AI appointment setter. Call {{lead.name}} from {{lead.company}}, introduce yourself clearly, ask how you can help, and try to book the next step."
  };

  const result = await startAiCall({ campaign, lead, step }, payload.retellAgentId);
  const existingIndex = db.leads.findIndex((item) => item.phone && item.phone === lead.phone);
  const mergedLead = existingIndex >= 0 ? { ...db.leads[existingIndex], ...lead } : lead;
  mergedLead.stage = result.status === "started" ? "Called" : "Call blocked";
  mergedLead.lastTouch = new Date().toISOString();
  mergedLead.nextAction = result.status === "started" ? "Review call outcome" : "Fix call provider setup";

  const activity = {
    id: id("act"),
    campaignId: campaign.id,
    leadId: mergedLead.id,
    channel: "call",
    title: step.title,
    body: step.body,
    scheduledFor: step.when,
    status: result.status,
    provider: result.provider,
    providerId: result.id || null,
    detail: result.detail,
    createdAt: new Date().toISOString()
  };

  if (existingIndex >= 0) db.leads[existingIndex] = mergedLead;
  else db.leads.push(mergedLead);
  db.campaigns.unshift({ ...campaign, createdAt: new Date().toISOString(), status: result.status });
  db.activities.unshift(activity);
  await writeDbAndSync(db);

  return { campaign, lead: mergedLead, activity, status: providerStatus() };
}

async function importCsvLeads(csvText) {
  const db = await readDb();
  const parsed = csvRowsToLeads(parseCsv(csvText));

  // Optional enrichment pass before write. Best-effort, swallows failures.
  let enrichResult = { enabled: false, enriched: 0 };
  try {
    enrichResult = await enrichment.enrichLeads(parsed);
    // If Clearbit didn't enrich (or isn't configured), try AI web search.
    if (!enrichResult.enabled || enrichResult.enriched < parsed.length) {
      try {
        const aiResult = await aiEnrichment.enrichLeadsWeb(parsed);
        if (aiResult.enabled) {
          enrichResult = {
            enabled: true,
            enriched: (enrichResult.enriched || 0) + aiResult.enriched,
            via: enrichResult.enabled ? "clearbit+ai_web" : "ai_web"
          };
        }
      } catch (error) { console.error("ai web enrichment failed", error.message); }
    }
  } catch (error) {
    console.error("enrichment failed", error.message);
  }

  let inserted = 0;
  let updated = 0;
  let fuzzyMerged = 0;
  for (const lead of parsed) {
    // Exact match first (email/phone), then fuzzy on (name, company).
    let existingIndex = findLeadIndex(db.leads, lead);
    let matchedFuzzy = false;
    if (existingIndex < 0) {
      existingIndex = leadDedupe.findFuzzyMatch(db.leads, lead);
      if (existingIndex >= 0) matchedFuzzy = true;
    }
    if (existingIndex >= 0) {
      db.leads[existingIndex] = { ...db.leads[existingIndex], ...lead, updatedAt: new Date().toISOString() };
      updated += 1;
      if (matchedFuzzy) fuzzyMerged += 1;
    } else {
      db.leads.push({ ...lead, importedAt: new Date().toISOString() });
      inserted += 1;
    }
  }
  await writeDbAndSync(db);
  sse.broadcast("leads.imported", { imported: parsed.length, inserted, updated, fuzzyMerged, enriched: enrichResult.enriched });
  return { imported: parsed.length, inserted, updated, fuzzyMerged, enriched: enrichResult.enriched, enrichmentEnabled: enrichResult.enabled, leads: parsed };
}

async function handleApi(req, res, url) {
  // Try the new route table first (forward-compatible: new endpoints
  // register through router.register and skip the if-chain entirely).
  if (await router.dispatch(req, res, url)) return;

  if (req.method === "GET" && url.pathname === "/api/events") {
    return sse.attach(res, req);
  }
  if (req.method === "GET" && url.pathname === "/api/health") {
    return json(res, 200, {
      ok: true,
      status: providerStatus(),
      time: new Date().toISOString(),
      queue: lastQueueTick
    });
  }
  if (req.method === "GET" && url.pathname === "/api/settings") {
    return json(res, 200, getSettingsSummary());
  }
  if (req.method === "POST" && url.pathname === "/api/settings") {
    return json(res, 200, await saveEnvSettings(validate(schemas.settings, await body(req))));
  }
  if (req.method === "GET" && url.pathname === "/api/crm") {
    return json(res, 200, await readDb());
  }
  if (req.method === "GET" && url.pathname === "/api/activities") {
    const limit = Math.min(200, Math.max(10, Number(url.searchParams.get("limit") || 50)));
    const cursor = Math.max(0, Number(url.searchParams.get("cursor") || 0));
    const db = await readDb();
    const activities = Array.isArray(db.activities) ? db.activities : [];
    const slice = activities.slice(cursor, cursor + limit).map(activitySnapshot);
    const nextCursor = cursor + slice.length < activities.length ? cursor + slice.length : null;
    return json(res, 200, { items: slice, nextCursor, total: activities.length });
  }
  if (req.method === "POST" && url.pathname === "/api/calls/sync") {
    const db = await readDb();
    const synced = await syncRetellCallStatuses(db);
    await writeDbAndSync(db);
    return json(res, 200, { ok: true, synced });
  }
  if (req.method === "POST" && url.pathname === "/api/queue/process") {
    const db = await readDb();
    const processed = await processQueuedActivities(db);
    const syncedCalls = await syncRetellCallStatuses(db);
    if (processed || syncedCalls) await writeDbAndSync(db);
    else await writeDb(db);
    lastQueueTick = { ranAt: new Date().toISOString(), processed, syncedCalls, error: "" };
    return json(res, 200, { ok: true, processed, syncedCalls });
  }
  if (req.method === "POST" && url.pathname === "/api/convex/sync") {
    const db = await readDb();
    const result = await syncDbToConvex(db);
    db.lastConvexSync = { ...result, syncedAt: new Date().toISOString() };
    await writeDb(db);
    return json(res, 200, db.lastConvexSync);
  }
  if (req.method === "GET" && url.pathname === "/api/convex/status") {
    return json(res, 200, await getConvexCounts());
  }
  if (req.method === "GET" && url.pathname === "/api/crm/raw") {
    return json(res, 200, await readDb());
  }
  if (req.method === "POST" && url.pathname === "/api/leads/import-csv") {
    const csv = await rawBody(req);
    return json(res, 201, await withDbLock("import-csv", () => importCsvLeads(csv)));
  }
  if (req.method === "GET" && url.pathname.startsWith("/api/leads/")) {
    const leadId = decodeURIComponent(url.pathname.split("/").pop());
    const db = await readDb();
    const lead = db.leads.find((item) => item.id === leadId);
    if (!lead) return json(res, 404, { error: "Lead not found" });
    return json(res, 200, leadSnapshot(lead));
  }
  if (req.method === "PUT" && url.pathname.startsWith("/api/leads/")) {
    const leadId = decodeURIComponent(url.pathname.split("/").pop());
    const payload = validate(schemas.leadUpdate, await body(req));
    const db = await readDb();
    const leadIndex = db.leads.findIndex((item) => item.id === leadId);
    if (leadIndex < 0) return json(res, 404, { error: "Lead not found" });
    const existing = db.leads[leadIndex];
    const updated = {
      ...existing,
      name: String(payload.name || existing.name || "").trim(),
      company: String(payload.company || existing.company || "").trim(),
      email: String(payload.email || "").trim(),
      phone: String(payload.phone || "").trim(),
      stage: String(payload.stage || existing.stage || "New").trim(),
      score: Math.max(0, Math.min(100, Number(payload.score || existing.score || 0))),
      source: String(payload.source || "").trim(),
      owner: String(payload.owner || "").trim(),
      tags: Array.isArray(payload.tags) ? payload.tags : String(payload.tags || "").split(",").map((tag) => tag.trim()).filter(Boolean),
      nextAction: String(payload.nextAction || "").trim(),
      notes: String(payload.notes || "").trim(),
      updatedAt: new Date().toISOString()
    };
    db.leads[leadIndex] = updated;
    await writeDbAndSync(db);
    return json(res, 200, leadSnapshot(updated));
  }
  if (req.method === "GET" && url.pathname.startsWith("/api/activities/")) {
    const activityId = decodeURIComponent(url.pathname.split("/").pop());
    const db = await readDb();
    const activity = db.activities.find((item) => item.id === activityId);
    if (!activity) return json(res, 404, { error: "Activity not found" });
    return json(res, 200, activitySnapshot(activity));
  }
  if (req.method === "PUT" && url.pathname.startsWith("/api/activities/")) {
    const activityId = decodeURIComponent(url.pathname.split("/").pop());
    const payload = validate(schemas.activityUpdate, await body(req));
    const db = await readDb();
    const activity = db.activities.find((item) => item.id === activityId);
    if (!activity) return json(res, 404, { error: "Activity not found" });
    if (!editableActivity(activity)) return json(res, 409, { error: "Only queued, paused, failed, or blocked activities can be edited." });
    activity.title = String(payload.title || activity.title).trim();
    activity.scheduledFor = String(payload.scheduledFor || activity.scheduledFor).trim();
    activity.body = String(payload.body || "").trim();
    activity.subject = String(payload.subject || "").trim();
    activity.html = String(payload.html || "").trim();
    activity.detail = "Edited by operator.";
    activity.status = payload.requeue ? "queued" : activity.status;
    activity.updatedAt = new Date().toISOString();
    await writeDbAndSync(db);
    return json(res, 200, activitySnapshot(activity));
  }
  if (req.method === "POST" && url.pathname.match(/^\/api\/activities\/[^/]+\/rewrite$/)) {
    const activityId = decodeURIComponent(url.pathname.split("/")[3]);
    const db = await readDb();
    const activity = db.activities.find((item) => item.id === activityId);
    if (!activity) return json(res, 404, { error: "Activity not found" });
    if (!editableActivity(activity)) return json(res, 409, { error: "Only queued, paused, failed, or blocked activities can be rewritten." });
    const campaign = db.campaigns.find((item) => item.id === activity.campaignId);
    const lead = db.leads.find((item) => item.id === activity.leadId);
    const rewritten = await rewriteActivityWithClaude({
      channel: activity.channel,
      title: activity.title,
      body: activity.body,
      campaign,
      lead
    });
    activity.title = rewritten.title;
    activity.body = rewritten.body;
    activity.subject = rewritten.subject;
    activity.html = rewritten.html;
    activity.detail = `AI rewritten for ${activity.channel}. Review before launch.`;
    activity.status = ["failed", "blocked", "paused_call_not_connected"].includes(activity.status) ? "queued" : activity.status;
    activity.updatedAt = new Date().toISOString();
    await writeDbAndSync(db);
    return json(res, 200, activitySnapshot(activity));
  }
  if (req.method === "GET" && url.pathname === "/api/retell-agents") {
    return json(res, 200, await listRetellAgents());
  }
  if (req.method === "GET" && url.pathname === "/api/retell-phone-numbers") {
    return json(res, 200, await listRetellPhoneNumbers());
  }
  if (req.method === "POST" && url.pathname === "/api/campaigns/generate-from-url") {
    const payload = await body(req);
    const generated = await generateFromUrl({
      url: String(payload.url || "").trim(),
      audienceHint: String(payload.audience || "").trim(),
      offerHint: String(payload.offer || "").trim()
    });
    return json(res, 200, generated);
  }
  if (req.method === "POST" && url.pathname === "/api/campaigns/preview") {
    const payload = validate(schemas.preview, await body(req));
    const desiredSteps = Number.isFinite(Number(payload.desiredSteps)) ? Number(payload.desiredSteps) : 12;
    const mode = String(payload.mode || "").trim().toLowerCase();
    return json(res, 200, {
      // Default to a fast, reliable plan generator so the UI never "hangs" in draft.
      // Users can AI-fill individual nodes (or the whole map) via step-generate.
      campaign: mode === "ai"
        ? await buildCampaign(payload.description || "", payload.audience || "", payload.offer || "")
        : buildCampaignFast(payload.description || "", payload.audience || "", payload.offer || "", desiredSteps),
      status: providerStatus()
    });
  }
  if (req.method === "POST" && url.pathname === "/api/campaigns/step-generate") {
    const payload = validate(schemas.stepGenerate, await body(req));
    const step = await generateStepWithClaude({
      channel: String(payload.channel || "").trim(),
      instruction: String(payload.instruction || "").trim(),
      campaign: {
        description: String(payload.description || "").trim(),
        audience: String(payload.audience || "").trim(),
        offer: String(payload.offer || "").trim()
      }
    });
    return json(res, 200, { step });
  }
  if (req.method === "POST" && url.pathname === "/api/campaigns") {
    const payload = validate(schemas.campaignCreate, await body(req));
    return json(res, 201, await withDbLock("orchestrate-campaign", () => orchestrateCampaign(payload)));
  }
  if (req.method === "POST" && url.pathname.match(/^\/api\/campaigns\/[^/]+\/pause$/)) {
    const campaignId = decodeURIComponent(url.pathname.split("/")[3]);
    const db = await readDb();
    const result = campaignControls.pauseCampaign(db, campaignId);
    if (!result.ok) return json(res, 404, { error: result.error });
    await writeDbAndSync(db);
    sse.broadcast("campaign.paused", { campaignId, paused: result.paused });
    return json(res, 200, { ok: true, paused: result.paused, campaign: result.campaign });
  }
  if (req.method === "POST" && url.pathname.match(/^\/api\/campaigns\/[^/]+\/resume$/)) {
    const campaignId = decodeURIComponent(url.pathname.split("/")[3]);
    const db = await readDb();
    const result = campaignControls.resumeCampaign(db, campaignId);
    if (!result.ok) return json(res, 404, { error: result.error });
    await writeDbAndSync(db);
    sse.broadcast("campaign.resumed", { campaignId, resumed: result.resumed });
    return json(res, 200, { ok: true, resumed: result.resumed, campaign: result.campaign });
  }
  if (req.method === "PATCH" && url.pathname.match(/^\/api\/campaigns\/[^/]+\/agent$/)) {
    const campaignId = decodeURIComponent(url.pathname.split("/")[3]);
    const payload = await body(req);
    const db = await readDb();
    const result = campaignControls.updateCampaignAgent(db, campaignId, payload && payload.retellAgentId);
    if (!result.ok) return json(res, 404, { error: result.error });
    await writeDbAndSync(db);
    sse.broadcast("campaign.agent_updated", { campaignId, retellAgentId: result.retellAgentId });
    return json(res, 200, { ok: true, retellAgentId: result.retellAgentId, campaign: result.campaign });
  }
  if (req.method === "POST" && url.pathname === "/api/calls/start") {
    const payload = validate(schemas.callStart, await body(req));
    return json(res, 201, await withDbLock("single-call", () => startSingleCall(payload)));
  }
  if (req.method === "POST" && url.pathname === "/api/retell-webhook") {
    const rawBuf = await readLimited(req, MAX_JSON_BYTES);
    if (!verifyRetellSignature(req, rawBuf)) return json(res, 401, { error: "Invalid webhook signature." });
    let event = {};
    try { event = rawBuf.length ? JSON.parse(rawBuf.toString("utf8")) : {}; }
    catch { return json(res, 400, { error: "Webhook body must be valid JSON." }); }
    return await withDbLock("retell-webhook", async () => {
    const db = await readDb();
    const callId = event.call_id || event.callId || (event.call && (event.call.call_id || event.call.callId));
    const transcript = event.transcript || event.transcript_with_tool_calls || event.call_transcript || "";
    const callActivity = db.activities.find((activity) => activity.providerId && activity.providerId === callId);
    const lead = callActivity ? db.leads.find((item) => item.id === callActivity.leadId) : null;
    const capturedEmail = extractEmail(transcript);
    if (lead && capturedEmail && !lead.email) {
      lead.email = capturedEmail;
      lead.stage = "Email captured";
      lead.nextAction = "Run queued follow-ups";
      lead.lastTouch = new Date().toISOString();
    }
    let intentNote = "";
    if (lead && transcript) {
      const result = await applyReplyToLead({ db, lead, channel: "call", text: transcript, providerId: callId, fromNumber: "" });
      intentNote = ` Intent: ${result.classification.intent}.`;
      if (result.pausedCount) intentNote += ` Paused ${result.pausedCount} queued.`;
    } else {
      db.activities.unshift({
        id: id("act"),
        campaignId: event.campaignId || (callActivity && callActivity.campaignId) || null,
        leadId: event.leadId || (lead && lead.id) || null,
        channel: "call",
        title: event.event || "Retell webhook",
        body: transcript || "Call event received.",
        scheduledFor: "webhook",
        status: "received",
        provider: "retell",
        providerId: callId || null,
        detail: capturedEmail ? `Webhook stored. Captured email ${capturedEmail}.` : "Webhook stored in CRM timeline.",
        createdAt: new Date().toISOString()
      });
    }
    if (capturedEmail && !intentNote.includes("Intent")) intentNote = ` Captured email ${capturedEmail}.`;
    await processQueuedActivities(db);
    await writeDbAndSync(db);
    return json(res, 200, { ok: true, note: intentNote.trim() });
    });
  }
  if (req.method === "POST" && url.pathname === "/api/sms-webhook/twilio") {
    const raw = await rawBody(req, MAX_JSON_BYTES);
    const params = parseFormBody(raw);
    const fullUrl = `https://${req.headers["x-forwarded-host"] || req.headers.host}${url.pathname}${url.search}`;
    if (!verifyTwilioSignature(req, fullUrl, params)) return json(res, 401, { error: "Invalid Twilio signature." });
    return await withDbLock("twilio-webhook", async () => {
      const db = await readDb();
      const fromNumber = params.From || "";
      const messageBody = params.Body || "";
      const messageSid = params.MessageSid || params.SmsSid || "";
      const leadIndex = findLeadByPhone(db.leads, fromNumber);
      const lead = leadIndex >= 0 ? db.leads[leadIndex] : null;
      const result = await applyReplyToLead({ db, lead, channel: "sms", text: messageBody, providerId: messageSid, fromNumber });
      await writeDbAndSync(db);
      return json(res, 200, { ok: true, intent: result.classification.intent, pausedCount: result.pausedCount });
    });
  }
  if (req.method === "POST" && url.pathname === "/api/sms-webhook/telnyx") {
    if (!verifyTelnyxSecret(url)) return json(res, 401, { error: "Invalid Telnyx secret." });
    const event = await body(req);
    return await withDbLock("telnyx-webhook", async () => {
      const payload = (event && event.data && event.data.payload) || {};
      const fromNumber = (payload.from && payload.from.phone_number) || "";
      const messageBody = payload.text || "";
      const messageSid = payload.id || "";
      const db = await readDb();
      const leadIndex = findLeadByPhone(db.leads, fromNumber);
      const lead = leadIndex >= 0 ? db.leads[leadIndex] : null;
      const result = await applyReplyToLead({ db, lead, channel: "sms", text: messageBody, providerId: messageSid, fromNumber });
      await writeDbAndSync(db);
      return json(res, 200, { ok: true, intent: result.classification.intent, pausedCount: result.pausedCount });
    });
  }
  if (req.method === "POST" && url.pathname === "/api/email-webhook/sendgrid") {
    // SendGrid Inbound Parse posts multipart/form-data. We accept either JSON
    // (for testing / proxies) or urlencoded form bodies. Auth: optional shared
    // secret in `?secret=...` matching SENDGRID_INBOUND_SECRET.
    const expected = String(process.env.SENDGRID_INBOUND_SECRET || "").trim();
    if (expected && !timingSafeEqualStr(url.searchParams.get("secret") || "", expected)) {
      return json(res, 401, { error: "Invalid SendGrid secret." });
    }
    const raw = await rawBody(req, MAX_JSON_BYTES);
    let payload = {};
    if ((req.headers["content-type"] || "").includes("application/json")) {
      try { payload = raw ? JSON.parse(raw) : {}; } catch { return json(res, 400, { error: "Invalid JSON." }); }
    } else {
      payload = parseFormBody(raw);
    }
    const fromAddress = String(payload.from || payload.From || "").match(/[^<\s]+@[^>\s]+/)?.[0] || "";
    const messageId = String(payload.message_id || payload["Message-ID"] || "").slice(0, 200);
    const cleanText = cleanInboundEmail({ text: payload.text || payload.body, html: payload.html });
    return await withDbLock("sendgrid-webhook", async () => {
      const db = await readDb();
      if (messageId && db.activities.some((a) => a.providerId === messageId && a.channel === "email" && a.status === "received")) {
        return json(res, 200, { ok: true, duplicate: true });
      }
      const leadIndex = db.leads.findIndex((l) => l.email && fromAddress && l.email.toLowerCase() === fromAddress.toLowerCase());
      const lead = leadIndex >= 0 ? db.leads[leadIndex] : null;
      const inboundSubject = String(payload.subject || payload.Subject || "").slice(0, 200);
      const headersBlob = payload.headers || {
        "In-Reply-To": payload["In-Reply-To"] || payload.in_reply_to,
        "References": payload.References || payload.references
      };
      const attribution = lead ? replyAttribution.attribute(db, lead.id, headersBlob) : { matchedActivityId: null, ids: [] };
      const result = await applyReplyToLead({ db, lead, channel: "email", text: cleanText, providerId: messageId, fromNumber: fromAddress, inboundSubject, replyToActivityId: attribution.matchedActivityId });
      // Signature parser: pull lead facts (name/title/company/phone/linkedin)
      // out of the signature block at the bottom of the cleaned reply, then
      // merge into the lead WITHOUT overwriting existing values.
      if (lead) {
        const sig = signatureParser.parseSignature(cleanText);
        if (Object.keys(sig).length) {
          const merged = require("./src/extractor").mergeIntoLead(lead, signatureParser.toExtraction(sig));
          if (merged.changedFields.length) {
            db.activities.unshift({
              id: id("act"),
              campaignId: null,
              leadId: lead.id,
              channel: "email",
              title: "Lead enriched from email signature",
              body: `Set ${merged.changedFields.join(", ")} from signature block`,
              scheduledFor: "auto",
              status: "log",
              provider: "signature_parser",
              detail: Object.entries(sig).map(([k, v]) => `${k}=${v}`).join(" | "),
              createdAt: new Date().toISOString()
            });
          }
        }
      }
      await writeDbAndSync(db);
      return json(res, 200, { ok: true, intent: result.classification.intent, pausedCount: result.pausedCount, attributedToActivity: attribution.matchedActivityId });
    });
  }
  if (req.method === "GET" && url.pathname.match(/^\/api\/track\/open\/[^/]+$/)) {
    const activityId = decodeURIComponent(url.pathname.split("/")[4]);
    return await withDbLock("track-open", async () => {
      const db = await readDb();
      const a = emailTracking.recordOpen(db, activityId);
      if (a) await writeDbAndSync(db);
      // Always respond with the pixel even on miss — the recipient's
      // browser shouldn't see a 404 leaking activity-existence info.
      const buf = Buffer.from(emailTracking.PIXEL_GIF_BASE64, "base64");
      res.writeHead(200, {
        "content-type": "image/gif",
        "content-length": String(buf.length),
        "cache-control": "no-store, no-cache, must-revalidate, max-age=0",
        "pragma": "no-cache"
      });
      res.end(buf);
    });
  }
  if (req.method === "GET" && url.pathname.match(/^\/api\/track\/click\/[^/]+$/)) {
    const activityId = decodeURIComponent(url.pathname.split("/")[4]);
    const target = String(url.searchParams.get("to") || "");
    return await withDbLock("track-click", async () => {
      const db = await readDb();
      const { url: redirectUrl } = emailTracking.recordClick(db, activityId, target);
      if (redirectUrl) await writeDbAndSync(db);
      // Even on missing/invalid: redirect somewhere safe rather than 404.
      const dest = redirectUrl || (target && /^https?:\/\//i.test(target) ? target : "/");
      res.writeHead(302, { location: dest });
      res.end();
    });
  }
  if (req.method === "GET" && url.pathname === "/api/analytics") {
    const db = await readDb();
    return json(res, 200, computeAnalytics(db));
  }
  if (req.method === "GET" && url.pathname === "/api/dnc") {
    const db = await readDb();
    const list = (db.leads || [])
      .filter((l) => l.optedOut)
      .map((l) => ({
        id: l.id,
        name: l.name,
        company: l.company,
        email: l.email,
        phone: l.phone,
        optedOutAt: l.optedOutAt,
        replyChannel: l.replyChannel || ""
      }));
    return json(res, 200, { count: list.length, leads: list });
  }
  if (req.method === "GET" && url.pathname === "/api/schedule/preview") {
    const tz = url.searchParams.get("timezone") || "America/New_York";
    const start = Number(url.searchParams.get("start") || 20);
    const end = Number(url.searchParams.get("end") || 9);
    const at = url.searchParams.get("at") || new Date().toISOString();
    const adjusted = adjustForSchedule(at, { schedule: { timezone: tz, quietHoursStart: start, quietHoursEnd: end } });
    return json(res, 200, { input: at, adjusted, schedule: resolveSchedule({ schedule: { timezone: tz, quietHoursStart: start, quietHoursEnd: end } }) });
  }
  if (req.method === "GET" && url.pathname === "/api/calls/agent-resolution") {
    // Diagnostic: shows which agent would be used for a given campaign id.
    // Pass ?campaignId=cmp_xxx (optional) to test a specific campaign.
    const campaignId = url.searchParams.get("campaignId") || "";
    const db = await readDb();
    const campaign = campaignId ? (db.campaigns || []).find((c) => c.id === campaignId) : null;
    const campaignAgent = campaign && campaign.retellAgentId ? String(campaign.retellAgentId).trim() : "";
    const envAgent = String(process.env.RETELL_AGENT_ID || "").trim();
    const wouldUse = campaignAgent || envAgent || null;
    const source = campaignAgent ? "campaign" : (envAgent ? "env" : "phone-number-default");
    return json(res, 200, {
      campaignId: campaignId || null,
      campaignAgent: campaignAgent || null,
      envAgent: envAgent || null,
      wouldUse,
      source,
      note: source === "phone-number-default"
        ? "No campaign-level agent set AND no RETELL_AGENT_ID env. Retell will use whichever agent is configured as the FROM number's outbound default in the dashboard."
        : source === "env"
        ? "Will use the env-default agent. To use a per-campaign agent, set campaign.retellAgentId at launch (or PATCH /api/campaigns/:id/agent)."
        : "Will use the campaign's per-launch agent override."
    });
  }
  if (req.method === "GET" && url.pathname === "/api/ai-responder/status") {
    return json(res, 200, aiResponder.status());
  }
  if (req.method === "POST" && url.pathname === "/api/ai-responder/test") {
    // Synthesize an inbound reply for a given lead and run the full
    // applyReplyToLead pipeline (classifier + branching + AI responder).
    // Use this to debug "why didn't AI reply" without needing a real SMS.
    const payload = await body(req);
    const leadId = String(payload.leadId || "").trim();
    const channel = (payload.channel === "email" ? "email" : "sms");
    const text = String(payload.text || "");
    if (!leadId || !text) return json(res, 400, { error: "leadId and text are required" });
    const db = await readDb();
    const lead = db.leads.find((l) => l.id === leadId);
    if (!lead) return json(res, 404, { error: "Lead not found" });
    const inboundSubject = String(payload.subject || "").slice(0, 200);
    const result = await applyReplyToLead({
      db, lead, channel, text, providerId: `test_${Date.now()}`, fromNumber: lead.phone || lead.email, inboundSubject
    });
    await writeDbAndSync(db);
    return json(res, 200, {
      ok: true,
      classification: result.classification,
      pausedCount: result.pausedCount,
      branchEnqueued: result.branchEnqueued,
      aiAction: result.aiAction,
      responderStatus: aiResponder.status()
    });
  }
  if (req.method === "GET" && url.pathname.match(/^\/api\/leads\/[^/]+\/thread$/)) {
    const leadId = decodeURIComponent(url.pathname.split("/")[3]);
    const db = await readDb();
    const lead = db.leads.find((l) => l.id === leadId);
    if (!lead) return json(res, 404, { error: "Lead not found" });
    return json(res, 200, {
      lead: leadSnapshot(lead),
      thread: buildThread(db, leadId),
      facts: {
        title: lead.title || "",
        timezone: lead.timezone || "",
        bestTime: lead.bestTime || "",
        decisionTimeline: lead.decisionTimeline || "",
        budget: lead.budget || "",
        location: lead.location || "",
        industry: lead.industry || "",
        companySize: lead.companySize || "",
        linkedin: lead.linkedin || "",
        domain: lead.domain || "",
        objections: lead.objections || [],
        competitors: lead.competitors || [],
        mentionedTopics: lead.mentionedTopics || [],
        mentionedUrls: lead.mentionedUrls || [],
        aiStage: lead.aiStage || "",
        aiIntent: lead.aiIntent || "",
        aiReason: lead.aiReason || "",
        aiConfidence: lead.aiConfidence || 0,
        score: lead.score || 0,
        replySentiment: lead.replySentiment || "",
        repliedAt: lead.repliedAt || "",
        optedOut: Boolean(lead.optedOut),
        optedOutAt: lead.optedOutAt || ""
      }
    });
  }
  if (req.method === "POST" && url.pathname === "/api/leads/search") {
    const payload = await body(req);
    const db = await readDb();
    const { limit, offset, ...query } = payload || {};
    return json(res, 200, searchLeads(db.leads || [], query, { limit, offset }));
  }
  if (req.method === "POST" && url.pathname === "/api/leads/bulk") {
    const payload = await body(req);
    return await withDbLock("leads-bulk", async () => {
      const db = await readDb();
      const result = bulkLeadActions.applyBulk(db, payload && payload.leadIds, payload && payload.action, payload && payload.value);
      await writeDbAndSync(db);
      sse.broadcast("leads.bulk_action", { action: payload && payload.action, applied: result.applied });
      return json(res, 200, result);
    });
  }
  if (req.method === "GET" && url.pathname === "/api/segments") {
    const db = await readDb();
    return json(res, 200, { segments: segments.listSegments(db) });
  }
  if (req.method === "POST" && url.pathname === "/api/segments") {
    const payload = await body(req);
    const db = await readDb();
    const seg = segments.createSegment(db, payload || {});
    await writeDbAndSync(db);
    return json(res, 201, seg);
  }
  if (req.method === "PATCH" && url.pathname.match(/^\/api\/segments\/[^/]+$/)) {
    const segId = decodeURIComponent(url.pathname.split("/")[3]);
    const payload = await body(req);
    const db = await readDb();
    const updated = segments.updateSegment(db, segId, payload || {});
    if (!updated) return json(res, 404, { error: "Segment not found" });
    await writeDbAndSync(db);
    return json(res, 200, updated);
  }
  if (req.method === "DELETE" && url.pathname.match(/^\/api\/segments\/[^/]+$/)) {
    const segId = decodeURIComponent(url.pathname.split("/")[3]);
    const db = await readDb();
    const deleted = segments.deleteSegment(db, segId);
    if (!deleted) return json(res, 404, { error: "Segment not found" });
    await writeDbAndSync(db);
    return json(res, 200, { ok: true });
  }
  if (req.method === "GET" && url.pathname.match(/^\/api\/segments\/[^/]+\/leads$/)) {
    const segId = decodeURIComponent(url.pathname.split("/")[3]);
    const db = await readDb();
    const leads = segments.segmentLeads(db, segId);
    if (leads === null) return json(res, 404, { error: "Segment not found" });
    return json(res, 200, { count: leads.length, leads: leads.map(leadSnapshot) });
  }
  if (req.method === "GET" && url.pathname === "/api/campaign-templates") {
    const db = await readDb();
    return json(res, 200, { templates: campaignTemplates.listTemplates(db) });
  }
  if (req.method === "POST" && url.pathname === "/api/campaign-templates") {
    const payload = await body(req);
    const db = await readDb();
    const tpl = payload && payload.fromCampaignId
      ? campaignTemplates.saveFromCampaign(db, String(payload.fromCampaignId), { name: payload.name, description: payload.description })
      : campaignTemplates.createTemplate(db, payload || {});
    await writeDbAndSync(db);
    return json(res, 201, tpl);
  }
  if (req.method === "DELETE" && url.pathname.match(/^\/api\/campaign-templates\/[^/]+$/)) {
    const tplId = decodeURIComponent(url.pathname.split("/")[3]);
    const db = await readDb();
    const deleted = campaignTemplates.deleteTemplate(db, tplId);
    if (!deleted) return json(res, 404, { error: "Template not found" });
    await writeDbAndSync(db);
    return json(res, 200, { ok: true });
  }
  if (req.method === "POST" && url.pathname.match(/^\/api\/campaign-templates\/[^/]+\/instantiate$/)) {
    const tplId = decodeURIComponent(url.pathname.split("/")[3]);
    const payload = await body(req);
    const db = await readDb();
    const inst = campaignTemplates.instantiate(db, tplId, payload || {});
    if (!inst) return json(res, 404, { error: "Template not found" });
    return json(res, 200, inst);
  }
  if (req.method === "POST" && url.pathname === "/api/leads/rescore") {
    const db = await readDb();
    rescoreAll(db);
    await writeDbAndSync(db);
    return json(res, 200, { ok: true, leads: db.leads.length });
  }
  if (req.method === "POST" && url.pathname === "/api/leads/ai-score-all") {
    const db = await readDb();
    const result = await aiScoring.rescoreAllAi(db);
    await writeDbAndSync(db);
    return json(res, 200, result);
  }
  if (req.method === "POST" && url.pathname.match(/^\/api\/leads\/[^/]+\/ai-score$/)) {
    const leadId = decodeURIComponent(url.pathname.split("/")[3]);
    const db = await readDb();
    const lead = db.leads.find((l) => l.id === leadId);
    if (!lead) return json(res, 404, { error: "Lead not found" });
    const result = await aiScoring.applyAiScore(lead, db.activities);
    await writeDbAndSync(db);
    return json(res, 200, { ok: Boolean(result), result });
  }
  if (req.method === "GET" && url.pathname.match(/^\/api\/campaigns\/[^/]+\/recommendations$/)) {
    const campaignId = decodeURIComponent(url.pathname.split("/")[3]);
    const db = await readDb();
    return json(res, 200, await recommend(db, campaignId));
  }
  if (req.method === "POST" && url.pathname.match(/^\/api\/leads\/[^/]+\/optout$/)) {
    const leadId = decodeURIComponent(url.pathname.split("/")[3]);
    const db = await readDb();
    const lead = db.leads.find((l) => l.id === leadId);
    if (!lead) return json(res, 404, { error: "Lead not found" });
    const result = await applyReplyToLead({ db, lead, channel: "manual", text: "STOP (manual)", providerId: null, fromNumber: "", useAi: false });
    await writeDbAndSync(db);
    return json(res, 200, { ok: true, pausedCount: result.pausedCount });
  }
  if (req.method === "POST" && url.pathname.match(/^\/api\/leads\/[^/]+\/enrich$/)) {
    const leadId = decodeURIComponent(url.pathname.split("/")[3]);
    return await withDbLock("enrich-lead", async () => {
      const db = await readDb();
      const lead = db.leads.find((l) => l.id === leadId);
      if (!lead) return json(res, 404, { error: "Lead not found" });
      const result = await aiEnrichment.enrichLeadsWeb([lead], { force: true });
      await writeDbAndSync(db);
      return json(res, 200, {
        ok: true,
        enabled: result.enabled,
        enriched: result.enriched,
        lead: leadSnapshot(lead)
      });
    });
  }
  if (req.method === "GET" && url.pathname === "/api/inbox") {
    const db = await readDb();
    return json(res, 200, { items: buildInbox(db) });
  }
  if (req.method === "POST" && url.pathname.match(/^\/api\/leads\/[^/]+\/draft-reply$/)) {
    const leadId = decodeURIComponent(url.pathname.split("/")[3]);
    const payload = await body(req);
    const channel = payload && payload.channel === "email" ? "email" : "sms";
    const db = await readDb();
    const lead = db.leads.find((l) => l.id === leadId);
    if (!lead) return json(res, 404, { error: "Lead not found" });
    const campaign = (db.campaigns || []).find((c) => c.id === payload.campaignId)
      || (db.activities || []).filter((a) => a.leadId === leadId && a.campaignId)
        .map((a) => (db.campaigns || []).find((c) => c.id === a.campaignId))
        .find(Boolean) || null;
    const result = await draftReplies({
      db, lead, campaign, channel,
      replyToText: String(payload.replyToText || "").slice(0, 2000),
      inboundSubject: String(payload.inboundSubject || "").slice(0, 200)
    });
    return json(res, 200, result);
  }
  if (req.method === "POST" && url.pathname.match(/^\/api\/leads\/[^/]+\/reply$/)) {
    // Manual outbound from a sales rep through the app. Logs as an
    // activity so the conversation thread (and AI responder context)
    // sees it.
    const leadId = decodeURIComponent(url.pathname.split("/")[3]);
    const payload = await body(req);
    const channel = payload && payload.channel === "email" ? "email" : "sms";
    const messageBody = String(payload.body || "").trim();
    const subject = String(payload.subject || "").slice(0, 200);
    if (!messageBody) return json(res, 400, { error: "body is required" });
    return await withDbLock("manual-reply", async () => {
      const db = await readDb();
      const lead = db.leads.find((l) => l.id === leadId);
      if (!lead) return json(res, 404, { error: "Lead not found" });
      if (lead.optedOut) return json(res, 409, { error: "Lead is opted out" });
      const campaign = { name: "Manual reply", goal: "", tone: "" };
      const step = { channel, body: messageBody, subject, title: "Manual reply" };
      let result;
      try {
        result = channel === "sms"
          ? await sendSms({ campaign, lead, step })
          : await sendEmail({ campaign, lead, step });
      } catch (error) {
        return json(res, 502, { error: `Send failed: ${error.message}` });
      }
      const now = new Date().toISOString();
      db.activities.unshift({
        id: id("act"),
        campaignId: null,
        leadId: lead.id,
        channel,
        title: "Manual reply",
        body: messageBody,
        subject: subject || undefined,
        scheduledFor: "manual",
        status: result.status || "sent",
        provider: result.provider || (channel === "sms" ? "twilio" : "resend"),
        providerId: result.id || null,
        detail: result.detail || "Sent by operator",
        createdAt: now
      });
      lead.lastTouch = now;
      await writeDbAndSync(db);
      sse.broadcast("lead.manual_reply", { leadId: lead.id, channel });
      return json(res, 200, { ok: true, status: result.status, providerId: result.id });
    });
  }
  if (req.method === "POST" && url.pathname === "/api/leads/enrich-all") {
    return await withDbLock("enrich-all", async () => {
      const db = await readDb();
      const result = await aiEnrichment.enrichLeadsWeb(db.leads || []);
      await writeDbAndSync(db);
      return json(res, 200, result);
    });
  }
  return json(res, 404, { error: "Not found" });
}

async function serveStatic(req, res, url) {
  const requested = url.pathname === "/" ? "/index.html" : url.pathname;
  const safePath = path.normalize(requested).replace(/^(\.\.[/\\])+/, "");
  const filePath = path.join(PUBLIC_DIR, safePath);
  if (!filePath.startsWith(PUBLIC_DIR)) {
    res.writeHead(403);
    res.end("Forbidden");
    return;
  }
  try {
    const file = await fs.readFile(filePath);
    const ext = path.extname(filePath);
    const types = {
      ".html": "text/html; charset=utf-8",
      ".css": "text/css; charset=utf-8",
      ".js": "text/javascript; charset=utf-8",
      ".json": "application/json; charset=utf-8"
    };
    res.writeHead(200, { "content-type": types[ext] || "application/octet-stream" });
    res.end(file);
  } catch {
    const index = await fs.readFile(path.join(PUBLIC_DIR, "index.html"));
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(index);
  }
}

async function queueTick() {
  if (queueTickRunning) return;
  queueTickRunning = true;
  try {
    await withDbLock("queueTick", async () => {
      const db = await readDb();
      const processed = await processQueuedActivities(db);
      const syncedCalls = await syncRetellCallStatuses(db);
      let autoPaused = { evaluated: 0, paused: [] };
      try { autoPaused = await autoPause.evaluateAndAutoPause(db); }
      catch (error) { console.error("auto-pause failed", error.message); }
      const dirty = processed || syncedCalls || autoPaused.paused.length;
      if (dirty) await writeDbAndSync(db); else await writeDb(db);
      lastQueueTick = { ranAt: new Date().toISOString(), processed, syncedCalls, autoPaused: autoPaused.paused.length, error: "" };
      if (dirty) sse.broadcast("queue.tick", { processed, syncedCalls, autoPaused: autoPaused.paused.length });
      for (const p of autoPaused.paused) {
        sse.broadcast("campaign.auto_paused", { campaignId: p.campaignId, reasons: p.reasons });
      }
    });
  } catch (error) {
    lastQueueTick = { ranAt: new Date().toISOString(), processed: 0, syncedCalls: 0, error: error.message || "Queue error" };
    console.error("Queue processing failed", error.message);
  } finally {
    queueTickRunning = false;
  }
}

async function handler(req, res) {
  const url = new URL(req.url, `http://${req.headers.host || "localhost"}`);
  res.setHeader("x-content-type-options", "nosniff");
  res.setHeader("referrer-policy", "no-referrer");
  res.setHeader("x-frame-options", "DENY");
  try {
    if (url.pathname.startsWith("/api/")) {
      if (!checkApiAuth(req, url)) return json(res, 401, { error: "Unauthorized" });
      return await handleApi(req, res, url);
    }
    await serveStatic(req, res, url);
  } catch (error) {
    json(res, error.statusCode || 500, { error: error.message || "Server error" });
  }
}

// Diagnostic endpoint listing what's registered with the new router.
// Migration target: every endpoint moves out of handleApi's if-chain into
// register() calls here. This endpoint also makes "did the new route work?"
// trivially testable.
router.register("GET", "/api/_routes", async (_req, res) => {
  json(res, 200, router.listRoutes());
});

// Vercel (@vercel/node) expects a request handler export.
module.exports = handler;
module.exports.handler = handler;
module.exports.parseCsv = parseCsv;
module.exports.csvRowsToLeads = csvRowsToLeads;
module.exports.validateCampaignSteps = validateCampaignSteps;
module.exports.extractEmail = extractEmail;
module.exports.normalizeLead = normalizeLead;
module.exports.dueDateForStep = dueDateForStep;
module.exports.findLeadIndex = findLeadIndex;
module.exports.findLeadByPhone = findLeadByPhone;
module.exports.normalizePhone = normalizePhone;
module.exports.applyReplyToLead = applyReplyToLead;
module.exports.saveEnvSettings = saveEnvSettings;
module.exports.applyRetryBackoff = applyRetryBackoff;
module.exports.dueDateForStep = dueDateForStep;

// Local dev / long-running mode: run the HTTP server + background worker.
if (require.main === module) {
  const server = http.createServer(handler);
  server.listen(PORT, () => {
    console.log(`Drip Funnel Mastery running at http://localhost:${PORT}`);
  });

  // On boot, run once immediately so campaigns continue even if nobody opens the site.
  queueTick();
  setInterval(queueTick, 60 * 1000);
}
