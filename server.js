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
const DEFAULT_TENANT_ID = "default";
let convexClient = null;
let convexApi = null;
let lastQueueTick = { ranAt: null, processed: 0, syncedCalls: 0, error: "" };
let queueTickRunning = false;
// When API_AUTH_TOKEN is set, everything except these paths needs a signed-in
// session (cookie from /login) or an `Authorization: Bearer` header.
const PUBLIC_API_PATHS = new Set([
  "/api/health",
  "/api/retell-webhook",
  "/api/sms-webhook/twilio",
  "/api/sms-webhook/telnyx",
  "/api/email-webhook/sendgrid",
  "/api/auth/login",
  "/api/auth/logout"
]);
const PUBLIC_API_ROUTES = new Set([]);
const SESSION_COOKIE = "dfm_session";
const SESSION_MAX_AGE_SECONDS = 30 * 24 * 60 * 60;

loadEnv();
// On serverless platforms (ex: Vercel), the code filesystem can be read-only.
// We use Convex as the primary store there and avoid creating local files.
if (!process.env.VERCEL) ensureDataFile();

async function getConvex() {
  if (!process.env.CONVEX_URL) return null;
  if (convexClient && convexApi) return { client: convexClient, api: convexApi };
  const { ConvexHttpClient } = await import("convex/browser");
  let api;
  try {
    ({ api } = await import("./convex/_generated/api.js"));
  } catch (error) {
    // Vercel only packages tracked files; Convex generated files are commonly
    // gitignored. `anyApi` produces the same dynamic function references we use
    // here and keeps production from crashing when generated artifacts are absent.
    console.warn(`Convex generated API unavailable; using dynamic API references. ${error.message}`);
    ({ anyApi: api } = await import("convex/server"));
  }
  convexClient = new ConvexHttpClient(process.env.CONVEX_URL);
  convexApi = api;
  return { client: convexClient, api: convexApi };
}

function currentTenantId() {
  return String(process.env.CRM_TENANT_ID || process.env.VERCEL_PROJECT_ID || DEFAULT_TENANT_ID).trim() || DEFAULT_TENANT_ID;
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
  const current = {};
  if (existsSync(envPath)) {
    const text = readFileSync(envPath, "utf8");
    for (const line of text.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const eq = trimmed.indexOf("=");
      if (eq === -1) continue;
      current[trimmed.slice(0, eq).trim()] = trimmed.slice(eq + 1).trim().replace(/^['"]|['"]$/g, "");
    }
  }

  for (const key of ENV_KEYS) {
    if (Object.prototype.hasOwnProperty.call(settings, key)) {
      const value = String(settings[key] || "").trim();
      if (value) current[key] = value;
      else delete current[key];
    }
  }

  const lines = [
    "PORT=4177",
    "",
    "# Email: Resend",
    `RESEND_API_KEY=${current.RESEND_API_KEY || ""}`,
    `EMAIL_FROM=${current.EMAIL_FROM || ""}`,
    "",
    "# AI campaign generation: Anthropic Claude",
    `ANTHROPIC_API_KEY=${current.ANTHROPIC_API_KEY || ""}`,
    "",
    "# SMS: Telnyx or Twilio",
    `TELNYX_API_KEY=${current.TELNYX_API_KEY || ""}`,
    `TELNYX_FROM_NUMBER=${current.TELNYX_FROM_NUMBER || ""}`,
    `TWILIO_ACCOUNT_SID=${current.TWILIO_ACCOUNT_SID || ""}`,
    `TWILIO_AUTH_TOKEN=${current.TWILIO_AUTH_TOKEN || ""}`,
    `TWILIO_FROM_NUMBER=${current.TWILIO_FROM_NUMBER || ""}`,
    "",
    "# AI phone calls: Retell",
    `RETELL_API_KEY=${current.RETELL_API_KEY || ""}`,
    `RETELL_FROM_NUMBER=${current.RETELL_FROM_NUMBER || ""}`,
    `RETELL_AGENT_ID=${current.RETELL_AGENT_ID || ""}`,
    `RETELL_WEBHOOK_SECRET=${current.RETELL_WEBHOOK_SECRET || ""}`,
    "",
    "# Integrations",
    `SLACK_WEBHOOK_URL=${current.SLACK_WEBHOOK_URL || ""}`,
    `HUBSPOT_PRIVATE_APP_TOKEN=${current.HUBSPOT_PRIVATE_APP_TOKEN || ""}`,
    `CALENDAR_BOOKING_URL=${current.CALENDAR_BOOKING_URL || ""}`,
    `SENDGRID_INBOUND_SECRET=${current.SENDGRID_INBOUND_SECRET || ""}`,
    `TELNYX_INBOUND_SECRET=${current.TELNYX_INBOUND_SECRET || ""}`,
    "",
    "# CRM sync target: Convex",
    `CONVEX_URL=${current.CONVEX_URL || ""}`,
    `CONVEX_DEPLOY_KEY=${current.CONVEX_DEPLOY_KEY || ""}`,
    ""
  ];

  await fs.writeFile(envPath, lines.join("\n"));
  for (const key of ENV_KEYS) {
    if (current[key]) process.env[key] = current[key];
    else delete process.env[key];
  }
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
      CALENDAR_BOOKING_URL: process.env.CALENDAR_BOOKING_URL || "",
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

function fromConvexDoc(doc) {
  const { _id, _creationTime, localId, ...rest } = doc || {};
  void _id;
  void _creationTime;
  return { id: localId, ...rest };
}

async function readDb() {
  if (process.env.CONVEX_URL && process.env.VERCEL) {
    const convex = await getConvex();
    if (!convex) return { campaigns: [], leads: [], activities: [], segments: [], campaignTemplates: [], createdAt: new Date().toISOString() };
    const tenantId = currentTenantId();
    const dump = await convex.client.query(convex.api.crm.dump, { tenantId });
    return {
      tenantId,
      tenants: (dump.tenants || []).map(fromConvexDoc),
      users: (dump.users || []).map(fromConvexDoc),
      campaigns: (dump.campaigns || []).map(fromConvexDoc),
      leads: (dump.leads || []).map(fromConvexDoc),
      activities: (dump.activities || []).map(fromConvexDoc),
      segments: (dump.segments || []).map(fromConvexDoc),
      campaignTemplates: (dump.campaignTemplates || []).map(fromConvexDoc),
      integrationConfigs: (dump.integrationConfigs || []).map(fromConvexDoc),
      createdAt: new Date().toISOString()
    };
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

function cleanOptionalNumber(value) {
  return value === undefined || value === null || value === "" ? undefined : Number(value);
}

function cleanOptionalBoolean(value) {
  return typeof value === "boolean" ? value : undefined;
}

function cleanStringArray(value) {
  return Array.isArray(value) ? value.map((item) => String(item || "").trim()).filter(Boolean) : undefined;
}

function convexTenant() {
  const now = new Date().toISOString();
  const tenantId = currentTenantId();
  return {
    localId: tenantId,
    name: process.env.CRM_TENANT_NAME || process.env.VERCEL_PROJECT_ID || "Default workspace",
    createdAt: now,
    updatedAt: now
  };
}

function convexStep(step) {
  return {
    channel: String(step.channel || "").trim(),
    title: String(step.title || "").trim(),
    when: String(step.when || "").trim(),
    delayMinutes: Number(step.delayMinutes || 0),
    body: String(step.body || ""),
    subject: cleanOptional(step.subject),
    html: cleanOptional(step.html),
    variants: Array.isArray(step.variants)
      ? step.variants
        .filter((variant) => String(variant && variant.body || "").trim())
        .map((variant) => ({
          subject: cleanOptional(variant.subject),
          body: String(variant.body || ""),
          html: cleanOptional(variant.html)
        }))
      : undefined
  };
}

function convexBranches(branches) {
  if (!branches || typeof branches !== "object") return undefined;
  const out = {};
  if (Array.isArray(branches.interested)) out.interested = branches.interested.map(convexStep);
  if (Array.isArray(branches.declined)) out.declined = branches.declined.map(convexStep);
  return Object.keys(out).length ? out : undefined;
}

function convexUser(user) {
  const tenantId = currentTenantId();
  return {
    tenantId,
    localId: user.id || user.email || `${tenantId}:operator`,
    email: cleanOptional(user.email),
    name: cleanOptional(user.name),
    role: user.role || "operator",
    createdAt: user.createdAt || new Date().toISOString(),
    updatedAt: new Date().toISOString()
  };
}

function convexLead(lead) {
  const tenantId = currentTenantId();
  return {
    tenantId,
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
    aiStage: cleanOptional(lead.aiStage),
    aiIntent: cleanOptional(lead.aiIntent),
    aiConfidence: cleanOptionalNumber(lead.aiConfidence),
    aiReason: cleanOptional(lead.aiReason),
    optedOut: cleanOptionalBoolean(lead.optedOut),
    optedOutAt: cleanOptional(lead.optedOutAt),
    replySentiment: cleanOptional(lead.replySentiment),
    replyChannel: cleanOptional(lead.replyChannel),
    repliedAt: cleanOptional(lead.repliedAt),
    title: cleanOptional(lead.title),
    timezone: cleanOptional(lead.timezone),
    bestTime: cleanOptional(lead.bestTime),
    decisionTimeline: cleanOptional(lead.decisionTimeline),
    budget: cleanOptional(lead.budget),
    location: cleanOptional(lead.location),
    industry: cleanOptional(lead.industry),
    companySize: cleanOptional(lead.companySize),
    linkedin: cleanOptional(lead.linkedin),
    domain: cleanOptional(lead.domain),
    enrichedAt: cleanOptional(lead.enrichedAt),
    enrichedBy: cleanOptional(lead.enrichedBy),
    lastEnrichmentAt: cleanOptional(lead.lastEnrichmentAt),
    objections: cleanStringArray(lead.objections),
    competitors: cleanStringArray(lead.competitors),
    mentionedTopics: cleanStringArray(lead.mentionedTopics),
    mentionedUrls: cleanStringArray(lead.mentionedUrls),
    importedAt: cleanOptional(lead.importedAt),
    createdAt: cleanOptional(lead.createdAt),
    updatedAt: new Date().toISOString()
  };
}

function convexCampaign(campaign) {
  const tenantId = currentTenantId();
  return {
    tenantId,
    localId: campaign.id,
    name: campaign.name || "",
    goal: campaign.goal || "",
    tone: campaign.tone || "",
    summary: campaign.summary || "",
    generatedBy: cleanOptional(campaign.generatedBy),
    steps: Array.isArray(campaign.steps) ? campaign.steps.map(convexStep) : [],
    branches: convexBranches(campaign.branches),
    status: campaign.status || "",
    pauseReason: cleanOptional(campaign.pauseReason),
    pauseAlarms: cleanStringArray(campaign.pauseAlarms),
    description: campaign.description || "",
    audience: campaign.audience || "",
    offer: campaign.offer || "",
    bookingUrl: cleanOptional(campaign.bookingUrl),
    voicemailMessage: cleanOptional(campaign.voicemailMessage),
    retellAgentId: cleanOptional(campaign.retellAgentId),
    fromTemplateId: cleanOptional(campaign.fromTemplateId),
    createdAt: campaign.createdAt || new Date().toISOString(),
    updatedAt: new Date().toISOString()
  };
}

function convexActivity(activity) {
  const tenantId = currentTenantId();
  return {
    tenantId,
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
    replyToActivityId: cleanOptional(activity.replyToActivityId),
    branch: cleanOptional(activity.branch),
    variantIndex: cleanOptionalNumber(activity.variantIndex),
    agentUsed: cleanOptional(activity.agentUsed),
    agentSource: cleanOptional(activity.agentSource),
    requestedAgentId: cleanOptional(activity.requestedAgentId),
    recordingUrl: cleanOptional(activity.recordingUrl),
    callLogUrl: cleanOptional(activity.callLogUrl),
    transcript: cleanOptional(activity.transcript),
    transcriptTurns: Array.isArray(activity.transcriptTurns) ? activity.transcriptTurns : undefined,
    callSummary: cleanOptional(activity.callSummary),
    userSentiment: cleanOptional(activity.userSentiment),
    callSuccessful: cleanOptionalBoolean(activity.callSuccessful),
    inVoicemail: cleanOptionalBoolean(activity.inVoicemail),
    callDurationMs: cleanOptionalNumber(activity.callDurationMs),
    callStartedAt: cleanOptional(activity.callStartedAt),
    callEndedAt: cleanOptional(activity.callEndedAt),
    disconnectionReason: cleanOptional(activity.disconnectionReason),
    lastAttemptAt: cleanOptional(activity.lastAttemptAt),
    lastSyncAt: cleanOptional(activity.lastSyncAt),
    createdAt: activity.createdAt || new Date().toISOString(),
    updatedAt: new Date().toISOString()
  };
}

function convexSegment(segment) {
  const tenantId = currentTenantId();
  return {
    tenantId,
    localId: segment.id,
    name: segment.name || "",
    description: cleanOptional(segment.description),
    query: segment.query || {},
    createdAt: segment.createdAt || new Date().toISOString(),
    updatedAt: segment.updatedAt || new Date().toISOString()
  };
}

function convexCampaignTemplate(template) {
  const tenantId = currentTenantId();
  return {
    tenantId,
    localId: template.id,
    name: template.name || "",
    description: cleanOptional(template.description),
    goal: cleanOptional(template.goal),
    tone: cleanOptional(template.tone),
    summary: cleanOptional(template.summary),
    audience: cleanOptional(template.audience),
    offer: cleanOptional(template.offer),
    steps: Array.isArray(template.steps) ? template.steps.map(convexStep) : [],
    branches: convexBranches(template.branches),
    bookingUrl: cleanOptional(template.bookingUrl),
    voicemailMessage: cleanOptional(template.voicemailMessage),
    sourceCampaignId: cleanOptional(template.sourceCampaignId),
    createdAt: template.createdAt || new Date().toISOString(),
    updatedAt: template.updatedAt || new Date().toISOString()
  };
}

function convexIntegrationConfigs() {
  const tenantId = currentTenantId();
  const settings = getSettingsSummary();
  const publicValues = settings.publicValues || {};
  return Object.entries(settings.configured || {}).map(([key, configured]) => ({
    tenantId,
    localId: `${tenantId}:${key}`,
    key,
    label: key.replaceAll("_", " "),
    configured: Boolean(configured),
    publicValue: Object.prototype.hasOwnProperty.call(publicValues, key) ? publicValues[key] : undefined,
    updatedAt: new Date().toISOString()
  }));
}

async function syncDbToConvex(db) {
  const convex = await getConvex();
  if (!convex) {
    return {
      enabled: false,
      tenants: 0,
      users: 0,
      leads: 0,
      campaigns: 0,
      activities: 0,
      segments: 0,
      campaignTemplates: 0,
      integrationConfigs: 0
    };
  }
  await convex.client.mutation(convex.api.crm.upsertTenant, convexTenant());
  let users = 0;
  let leads = 0;
  let campaigns = 0;
  let activities = 0;
  let segments = 0;
  let campaignTemplates = 0;
  let integrationConfigs = 0;
  for (const user of db.users || []) {
    await convex.client.mutation(convex.api.crm.upsertUser, convexUser(user));
    users += 1;
  }
  for (const lead of db.leads || []) {
    await convex.client.mutation(convex.api.crm.upsertLead, convexLead(lead));
    leads += 1;
  }
  for (const campaign of db.campaigns || []) {
    await convex.client.mutation(convex.api.crm.upsertCampaign, convexCampaign(campaign));
    campaigns += 1;
  }
  for (const activity of db.activities || []) {
    await convex.client.mutation(convex.api.crm.upsertActivity, convexActivity(activity));
    activities += 1;
  }
  for (const segment of db.segments || []) {
    await convex.client.mutation(convex.api.crm.upsertSegment, convexSegment(segment));
    segments += 1;
  }
  for (const template of db.campaignTemplates || []) {
    await convex.client.mutation(convex.api.crm.upsertCampaignTemplate, convexCampaignTemplate(template));
    campaignTemplates += 1;
  }
  for (const integrationConfig of convexIntegrationConfigs()) {
    await convex.client.mutation(convex.api.crm.upsertIntegrationConfig, integrationConfig);
    integrationConfigs += 1;
  }
  return {
    enabled: true,
    tenants: 1,
    users,
    leads,
    campaigns,
    activities,
    segments,
    campaignTemplates,
    integrationConfigs
  };
}

async function getConvexCounts() {
  const convex = await getConvex();
  if (!convex) return { enabled: false };
  const counts = await convex.client.query(convex.api.crm.counts, { tenantId: currentTenantId() });
  return { enabled: true, ...counts };
}

async function syncLeadSliceToConvex(db, lead, campaigns = []) {
  const convex = await getConvex();
  if (!convex || !lead) return { enabled: false, activities: 0 };
  await convex.client.mutation(convex.api.crm.upsertTenant, convexTenant());
  for (const campaign of campaigns || []) {
    if (campaign) await convex.client.mutation(convex.api.crm.upsertCampaign, convexCampaign(campaign));
  }
  await convex.client.mutation(convex.api.crm.upsertLead, convexLead(lead));
  let activities = 0;
  for (const activity of db.activities || []) {
    if (activity.leadId !== lead.id) continue;
    await convex.client.mutation(convex.api.crm.upsertActivity, convexActivity(activity));
    activities += 1;
  }
  return { enabled: true, leads: 1, activities };
}

async function writeDbAndSyncLeadSlice(db, lead, campaigns = []) {
  if (process.env.CONVEX_URL && process.env.VERCEL) {
    await syncLeadSliceToConvex(db, lead, campaigns);
    return;
  }
  await writeDb(db);
  syncLeadSliceToConvex(db, lead, campaigns).catch((error) => {
    console.error("Background Convex lead sync failed", error);
  });
}

async function writeDbAndSync(db) {
  if (process.env.CONVEX_URL && process.env.VERCEL) {
    // Serverless: Convex is the primary store; do not write local files.
    await syncDbToConvex(db);
    return;
  }
  await writeDb(db);
  try {
    db.lastConvexSync = await syncDbToConvex(db);
    db.lastConvexSync.syncedAt = new Date().toISOString();
    await writeDb(db);
  } catch (error) {
    db.lastConvexSync = { enabled: true, error: error.message, syncedAt: new Date().toISOString() };
    await writeDb(db);
  }
}

function id(prefix) {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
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

function authToken() {
  return String(process.env.API_AUTH_TOKEN || "").trim();
}

// The cookie never holds the token itself, only an HMAC derived from it, so
// changing API_AUTH_TOKEN signs every browser out.
function sessionValue(token) {
  return crypto.createHmac("sha256", token).update("dfm-console-session-v1").digest("hex");
}

function parseCookies(req) {
  const out = {};
  for (const part of String(req.headers.cookie || "").split(";")) {
    const index = part.indexOf("=");
    if (index < 0) continue;
    const key = part.slice(0, index).trim();
    if (key) out[key] = decodeURIComponent(part.slice(index + 1).trim());
  }
  return out;
}

function hasValidSession(req) {
  const token = authToken();
  if (!token) return true;
  const cookie = parseCookies(req)[SESSION_COOKIE];
  return Boolean(cookie) && timingSafeEqualStr(cookie, sessionValue(token));
}

function isHttps(req) {
  return Boolean(process.env.VERCEL) || String(req.headers["x-forwarded-proto"] || "").split(",")[0].trim() === "https";
}

function sessionCookie(req, value, maxAge) {
  const parts = [`${SESSION_COOKIE}=${value}`, "Path=/", "HttpOnly", "SameSite=Strict", `Max-Age=${maxAge}`];
  if (isHttps(req)) parts.push("Secure");
  return parts.join("; ");
}

async function handleLogin(req, res) {
  const token = authToken();
  if (!token) return json(res, 200, { ok: true, authRequired: false });
  const payload = await body(req);
  const provided = String((payload && payload.token) || "").trim();
  if (!provided || !timingSafeEqualStr(provided, token)) {
    await new Promise((resolve) => setTimeout(resolve, 400));
    return json(res, 401, { error: "That sign-in key is not right." });
  }
  res.setHeader("set-cookie", sessionCookie(req, sessionValue(token), SESSION_MAX_AGE_SECONDS));
  return json(res, 200, { ok: true });
}

function handleLogout(req, res) {
  res.setHeader("set-cookie", sessionCookie(req, "", 0));
  return json(res, 200, { ok: true });
}

const LOGIN_PAGE = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>Sign in - Drip Funnel</title>
<style>
  :root { color-scheme: light dark; font-family: Inter, system-ui, -apple-system, "Segoe UI", sans-serif; }
  body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: #f4f5fb; color: #151827; }
  form { width: min(360px, calc(100vw - 48px)); background: #fff; border: 1px solid #e3e5f0; border-radius: 14px; padding: 28px; box-shadow: 0 12px 32px rgba(21, 24, 39, 0.08); }
  .mark { display: inline-grid; place-items: center; width: 40px; height: 40px; border-radius: 10px; background: #4f46e5; color: #fff; font-weight: 700; }
  h1 { font-size: 20px; margin: 16px 0 4px; }
  p { margin: 0 0 20px; color: #5b6075; font-size: 14px; }
  label { display: block; font-size: 13px; font-weight: 600; margin-bottom: 6px; }
  input { width: 100%; box-sizing: border-box; padding: 10px 12px; border: 1px solid #cfd3e3; border-radius: 8px; font: inherit; }
  button { margin-top: 16px; width: 100%; padding: 11px; border: 0; border-radius: 8px; background: #4f46e5; color: #fff; font: inherit; font-weight: 600; cursor: pointer; }
  button:disabled { opacity: 0.6; cursor: wait; }
  .error { min-height: 18px; margin: 10px 0 0; color: #b42318; font-size: 13px; }
  @media (prefers-color-scheme: dark) {
    body { background: #0f1120; color: #eef0fa; }
    form { background: #171a2e; border-color: #2a2e48; box-shadow: none; }
    p { color: #a3a8c3; }
    input { background: #0f1120; color: #eef0fa; border-color: #33385a; }
  }
</style>
</head>
<body>
<form id="login" autocomplete="on">
  <span class="mark" aria-hidden="true">DF</span>
  <h1>Drip Funnel</h1>
  <p>Sign in to open the operator console.</p>
  <label for="token">Sign-in key</label>
  <input id="token" name="password" type="password" autocomplete="current-password" required autofocus>
  <button type="submit" id="submit">Sign in</button>
  <p class="error" id="error" role="alert"></p>
</form>
<script>
  const form = document.getElementById("login");
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const button = document.getElementById("submit");
    const error = document.getElementById("error");
    button.disabled = true;
    error.textContent = "";
    try {
      const response = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ token: document.getElementById("token").value })
      });
      if (response.ok) { window.location.replace("/"); return; }
      const data = await response.json().catch(() => ({}));
      error.textContent = data.error || "Sign-in failed.";
    } catch {
      error.textContent = "Could not reach the server. Try again.";
    } finally {
      button.disabled = false;
    }
  });
</script>
</body>
</html>
`;

function checkApiAuth(req, url) {
  const token = authToken();
  if (!token) return true; // auth disabled when no token configured
  if (PUBLIC_API_PATHS.has(url.pathname)) return true;
  if (PUBLIC_API_ROUTES.has(`${req.method} ${url.pathname}`)) return true;
  if (hasValidSession(req)) return true;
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
    title: channel === "manual" ? "Manual opt-out" : `Inbound ${channel} reply${lead ? "" : " (no matching lead)"}`,
    body: String(text || ""),
    scheduledFor: "inbound",
    status: "received",
    provider: channel === "manual" ? "crm" : channel === "sms" ? (providerId && providerId.startsWith("SM") ? "twilio" : "telnyx") : "retell",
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
  if (useAi && lead && classification.intent === "unknown" && (channel === "sms" || channel === "email")) {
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

function applyManualOptIn(db, lead) {
  if (!db || !lead) return { requeuedCount: 0, lead: null };
  const now = new Date().toISOString();
  lead.optedOut = false;
  lead.optedOutAt = "";
  if (/opted out|suppressed|do not contact/i.test(String(lead.stage || ""))) {
    lead.stage = lead.repliedAt ? "Replied" : "Queued";
  }
  lead.updatedAt = now;
  let requeuedCount = 0;
  for (const activity of db.activities || []) {
    if (activity.leadId !== lead.id || activity.status !== "paused_optout") continue;
    activity.status = "queued";
    activity.detail = "Requeued after manual opt-in.";
    activity.updatedAt = now;
    requeuedCount += 1;
  }
  return { requeuedCount, lead };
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
  // The first-wave launch steps are explicitly operator-triggered live sends.
  // Honor "Launch wave - immediately" instead of quietly pushing them to the
  // next business window; later drip touches still respect quiet hours.
  if (delay === 0) return target;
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
    html: activity.html || ""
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
    if (result.requestedAgentId !== undefined) activity.requestedAgentId = result.requestedAgentId;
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

function validateCampaignSteps(steps, { requireFirstWave = true, minSteps = 3 } = {}) {
  if (!Array.isArray(steps)) return { ok: false, error: "campaign.steps must be an array." };
  if (steps.length < minSteps) return { ok: false, error: `campaign.steps must have at least ${minSteps} touches.` };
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
    const variants = Array.isArray(step.variants)
      ? step.variants.slice(0, 10).map((variant) => ({
        subject: String(variant && variant.subject || "").trim(),
        body: String(variant && variant.body || "").trim(),
        html: String(variant && variant.html || "").trim()
      })).filter((variant) => variant.subject || variant.body || variant.html)
      : [];
    normalized.push({ channel, title, when, delayMinutes, body, subject, html, variants });
  }
  if (!requireFirstWave) return { ok: true, steps: normalized.sort((a, b) => a.delayMinutes - b.delayMinutes) };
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
    const branches = {};
    for (const key of ["interested", "declined"]) {
      const branchSteps = (payload.campaign.branches && payload.campaign.branches[key]) || [];
      if (!branchSteps.length) continue;
      const branch = validateCampaignSteps(branchSteps, { requireFirstWave: false, minSteps: 1 });
      if (!branch.ok) {
        const err = new Error(`Branch ${key}: ${branch.error}`);
        err.statusCode = 400;
        throw err;
      }
      branches[key] = branch.steps;
    }
    campaign = {
      name: String(payload.campaign.name || "Custom drip").trim() || "Custom drip",
      goal: String(payload.campaign.goal || "convert interest into a conversation").trim(),
      tone: String(payload.campaign.tone || "professional").trim(),
      summary: String(payload.campaign.summary || "Custom drip campaign.").trim(),
      bookingUrl: String(payload.campaign.bookingUrl || "").trim(),
      generatedBy: "operator",
      steps: validated.steps,
      branches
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
    bookingUrl: campaign.bookingUrl || "",
    retellAgentId: payload.retellAgentId || ""
  };
  if ((campaignRecord.steps || []).some((step) => step.channel === "call") && !campaignRecord.retellAgentId && !process.env.RETELL_AGENT_ID) {
    const err = new Error("Choose a Retell agent before launching calls. Without an agent override, Retell will use the phone number dashboard default.");
    err.statusCode = 400;
    throw err;
  }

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
        if (result.requestedAgentId !== undefined) activity.requestedAgentId = result.requestedAgentId;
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
  const existingIndexById = payload.leadId ? db.leads.findIndex((item) => item.id === payload.leadId) : -1;
  const existingById = existingIndexById >= 0 ? db.leads[existingIndexById] : null;
  const lead = normalizeLead({
    ...(existingById || {}),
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
  const normalizedPhone = normalizePhone(lead.phone);
  const existingIndex = existingIndexById >= 0
    ? existingIndexById
    : db.leads.findIndex((item) => item.phone && normalizePhone(item.phone) === normalizedPhone);
  const mergedLead = existingIndex >= 0 ? { ...db.leads[existingIndex], ...lead, id: db.leads[existingIndex].id } : lead;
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
    agentUsed: result.agentId || null,
    requestedAgentId: result.requestedAgentId || null,
    agentSource: result.agentSource || "",
    detail: result.detail,
    createdAt: new Date().toISOString()
  };

  const campaignRecord = { ...campaign, createdAt: new Date().toISOString(), status: result.status };
  if (existingIndex >= 0) db.leads[existingIndex] = mergedLead;
  else db.leads.push(mergedLead);
  db.campaigns.unshift(campaignRecord);
  db.activities.unshift(activity);
  await writeDbAndSyncLeadSlice(db, mergedLead, [campaignRecord]);

  return { campaign, lead: mergedLead, activity, status: providerStatus() };
}

async function importCsvLeads(csvText) {
  const db = await readDb();
  const parsed = csvRowsToLeads(parseCsv(csvText));

  // Optional enrichment pass before write. Best-effort, swallows failures.
  let enrichResult = { enabled: false, enriched: 0 };
  try {
    enrichResult = await enrichment.enrichLeads(parsed);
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
  if (req.method === "POST" && url.pathname === "/api/auth/login") {
    return handleLogin(req, res);
  }
  if (req.method === "POST" && url.pathname === "/api/auth/logout") {
    return handleLogout(req, res);
  }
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
    return json(res, 201, await importCsvLeads(await rawBody(req)));
  }
  if (req.method === "GET" && url.pathname.startsWith("/api/leads/") && !url.pathname.match(/^\/api\/leads\/[^/]+\/thread$/)) {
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
    activity.variants = Array.isArray(payload.variants) ? payload.variants : activity.variants;
    const requestedStatus = String(payload.status || "").trim();
    if (requestedStatus === "cancelled") {
      activity.status = "cancelled";
      activity.detail = "Cancelled by operator.";
    } else {
      activity.detail = "Edited by operator.";
      activity.status = payload.requeue ? "queued" : activity.status;
    }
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
    return json(res, 201, await orchestrateCampaign(validate(schemas.campaignCreate, await body(req))));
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
    return json(res, 201, await startSingleCall(validate(schemas.callStart, await body(req))));
  }
  if (req.method === "POST" && url.pathname === "/api/retell-webhook") {
    const rawBuf = await readLimited(req, MAX_JSON_BYTES);
    if (!verifyRetellSignature(req, rawBuf)) return json(res, 401, { error: "Invalid webhook signature." });
    let event = {};
    try { event = rawBuf.length ? JSON.parse(rawBuf.toString("utf8")) : {}; }
    catch { return json(res, 400, { error: "Webhook body must be valid JSON." }); }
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
  }
  if (req.method === "POST" && url.pathname === "/api/sms-webhook/twilio") {
    const raw = await rawBody(req, MAX_JSON_BYTES);
    const params = parseFormBody(raw);
    const fullUrl = `https://${req.headers["x-forwarded-host"] || req.headers.host}${url.pathname}${url.search}`;
    if (!verifyTwilioSignature(req, fullUrl, params)) return json(res, 401, { error: "Invalid Twilio signature." });
    const db = await readDb();
    const fromNumber = params.From || "";
    const messageBody = params.Body || "";
    const messageSid = params.MessageSid || params.SmsSid || "";
    const leadIndex = findLeadByPhone(db.leads, fromNumber);
    const lead = leadIndex >= 0 ? db.leads[leadIndex] : null;
    const result = await applyReplyToLead({ db, lead, channel: "sms", text: messageBody, providerId: messageSid, fromNumber });
    await writeDbAndSync(db);
    return json(res, 200, { ok: true, intent: result.classification.intent, pausedCount: result.pausedCount });
  }
  if (req.method === "POST" && url.pathname === "/api/sms-webhook/telnyx") {
    if (!verifyTelnyxSecret(url)) return json(res, 401, { error: "Invalid Telnyx secret." });
    const event = await body(req);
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
    const db = await readDb();
    // Idempotency: SendGrid retries the webhook on non-2xx. If we've already
    // logged this message_id as an inbound activity, return success without
    // re-processing - otherwise the same reply triggers branching, scoring,
    // and outbox events twice.
    if (messageId && db.activities.some((a) => a.providerId === messageId && a.channel === "email" && a.status === "received")) {
      return json(res, 200, { ok: true, duplicate: true });
    }
    const leadIndex = db.leads.findIndex((l) => l.email && fromAddress && l.email.toLowerCase() === fromAddress.toLowerCase());
    const lead = leadIndex >= 0 ? db.leads[leadIndex] : null;
    const inboundSubject = String(payload.subject || payload.Subject || "").slice(0, 200);
    // Per-touch reply attribution. SendGrid forwards the original headers as
    // either a `headers` blob or fields like `In-Reply-To` / `References`.
    const headersBlob = payload.headers || {
      "In-Reply-To": payload["In-Reply-To"] || payload.in_reply_to,
      "References": payload.References || payload.references
    };
    const attribution = lead ? replyAttribution.attribute(db, lead.id, headersBlob) : { matchedActivityId: null, ids: [] };
    const result = await applyReplyToLead({ db, lead, channel: "email", text: cleanText, providerId: messageId, fromNumber: fromAddress, inboundSubject, replyToActivityId: attribution.matchedActivityId });
    await writeDbAndSync(db);
    return json(res, 200, { ok: true, intent: result.classification.intent, pausedCount: result.pausedCount, attributedToActivity: attribution.matchedActivityId });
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
    const generatedAgent = campaign && campaign.retellGeneratedAgentId ? String(campaign.retellGeneratedAgentId).trim() : "";
    const baseAgent = campaign && campaign.retellBaseAgentId ? String(campaign.retellBaseAgentId).trim() : "";
    const envAgent = String(process.env.RETELL_AGENT_ID || "").trim();
    const wouldUse = generatedAgent || campaignAgent || envAgent || null;
    const source = generatedAgent ? "campaign-generated" : (campaignAgent ? "campaign" : (envAgent ? "env" : "phone-number-default"));
    return json(res, 200, {
      campaignId: campaignId || null,
      campaignAgent: campaignAgent || null,
      generatedAgent: generatedAgent || null,
      baseAgent: baseAgent || null,
      envAgent: envAgent || null,
      wouldUse,
      source,
      note: source === "phone-number-default"
        ? "No campaign-level agent set AND no RETELL_AGENT_ID env. Calls are blocked until an agent is selected, so Retell cannot silently use the phone number's dashboard default."
        : source === "env"
        ? "Will use the env-default agent. To use a per-campaign agent, set campaign.retellAgentId at launch (or PATCH /api/campaigns/:id/agent)."
        : source === "campaign-generated"
        ? "Will use the generated Retell LLM caller created from the selected campaign agent, so the prompt-generated script is the agent brain."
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
        enrichedAt: lead.enrichedAt || "",
        enrichedBy: lead.enrichedBy || "",
        lastEnrichmentAt: lead.lastEnrichmentAt || "",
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
    const db = await readDb();
    const result = bulkLeadActions.applyBulk(db, payload && payload.leadIds, payload && payload.action, payload && payload.value);
    await writeDbAndSync(db);
    sse.broadcast("leads.bulk_action", { action: payload && payload.action, applied: result.applied });
    return json(res, 200, result);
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
    await writeDbAndSyncLeadSlice(db, lead);
    return json(res, 200, { ok: true, leadId: lead.id, optedOut: Boolean(lead.optedOut), stage: lead.stage, pausedCount: result.pausedCount });
  }
  if (req.method === "POST" && url.pathname.match(/^\/api\/leads\/[^/]+\/optin$/)) {
    const leadId = decodeURIComponent(url.pathname.split("/")[3]);
    const db = await readDb();
    const lead = db.leads.find((l) => l.id === leadId);
    if (!lead) return json(res, 404, { error: "Lead not found" });
    const result = applyManualOptIn(db, lead);
    await writeDbAndSyncLeadSlice(db, lead);
    sse.broadcast("lead.opted_in", { leadId: lead.id, requeuedCount: result.requeuedCount });
    return json(res, 200, { ok: true, leadId: lead.id, optedOut: false, stage: lead.stage, requeuedCount: result.requeuedCount });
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
    const db = await readDb();
    const processed = await processQueuedActivities(db);
    const syncedCalls = await syncRetellCallStatuses(db);
    // Auto-pause underperforming campaigns (env-gated, best-effort).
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
    if (url.pathname === "/login" || url.pathname === "/login.html") {
      if (authToken() && hasValidSession(req)) {
        res.writeHead(302, { location: "/", "cache-control": "no-store" });
        return res.end();
      }
      res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
      return res.end(LOGIN_PAGE);
    }
    if (!hasValidSession(req)) {
      res.writeHead(302, { location: "/login", "cache-control": "no-store" });
      return res.end();
    }
    res.setHeader("cache-control", "no-store");
    await serveStatic(req, res, url);
  } catch (error) {
    json(res, error.statusCode || 500, { error: error.message || "Server error" });
  }
}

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
module.exports.applyManualOptIn = applyManualOptIn;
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
