// Saved campaign templates.
//
// A template is a campaign skeleton (name, goal, tone, summary, audience,
// offer, steps, branches, voicemailMessage, bookingUrl) without the lead
// list. saveFromCampaign() snapshots an existing campaign so its proven
// structure can be reused; instantiate() returns a launch-ready payload
// that the operator only has to add leads to.

function genId(prefix) {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

function ensureTemplates(db) {
  if (!Array.isArray(db.campaignTemplates)) db.campaignTemplates = [];
  return db.campaignTemplates;
}

function pickTemplateFields(c) {
  return {
    name: c.name || "",
    goal: c.goal || "",
    tone: c.tone || "",
    summary: c.summary || "",
    audience: c.audience || "",
    offer: c.offer || "",
    steps: Array.isArray(c.steps) ? c.steps.map(cleanStep) : [],
    branches: c.branches && typeof c.branches === "object" ? {
      interested: Array.isArray(c.branches.interested) ? c.branches.interested.map(cleanStep) : [],
      declined: Array.isArray(c.branches.declined) ? c.branches.declined.map(cleanStep) : []
    } : undefined,
    bookingUrl: c.bookingUrl || "",
    voicemailMessage: c.voicemailMessage || ""
  };
}

function cleanStep(s) {
  return {
    channel: s.channel,
    title: s.title || "",
    when: s.when || "",
    delayMinutes: Number.isFinite(Number(s.delayMinutes)) ? Number(s.delayMinutes) : 0,
    body: s.body || "",
    subject: s.subject || "",
    html: s.html || "",
    variants: Array.isArray(s.variants) ? s.variants : undefined
  };
}

function listTemplates(db) {
  return ensureTemplates(db);
}

function getTemplate(db, id) {
  return ensureTemplates(db).find((t) => t.id === id) || null;
}

function createTemplate(db, payload) {
  ensureTemplates(db);
  const name = String((payload && payload.name) || "").trim();
  if (!name) {
    const err = new Error("name is required");
    // @ts-ignore
    err.statusCode = 400;
    throw err;
  }
  const tpl = {
    id: genId("tpl"),
    ...pickTemplateFields(payload || {}),
    name,
    description: String((payload && payload.description) || "").trim(),
    createdAt: new Date().toISOString()
  };
  db.campaignTemplates.push(tpl);
  return tpl;
}

/**
 * @param {object} db
 * @param {string} campaignId
 * @param {{ name?: string, description?: string }} [opts]
 */
function saveFromCampaign(db, campaignId, { name, description } = {}) {
  const c = (db.campaigns || []).find((x) => x.id === campaignId);
  if (!c) {
    const err = new Error("Campaign not found");
    // @ts-ignore
    err.statusCode = 404;
    throw err;
  }
  ensureTemplates(db);
  const tpl = {
    id: genId("tpl"),
    ...pickTemplateFields(c),
    // Operator-supplied name/description win over the source campaign's.
    name: String(name || c.name || "Untitled template").trim(),
    description: String(description || `Saved from campaign ${c.id}`).trim(),
    createdAt: new Date().toISOString(),
    sourceCampaignId: c.id
  };
  db.campaignTemplates.push(tpl);
  return tpl;
}

function deleteTemplate(db, id) {
  const before = ensureTemplates(db).length;
  db.campaignTemplates = db.campaignTemplates.filter((t) => t.id !== id);
  return db.campaignTemplates.length < before;
}

/**
 * Build a campaignCreate-shaped payload from a template, ready for
 * POST /api/campaigns once the operator adds leads.
 */
/**
 * @param {object} db
 * @param {string} id
 * @param {{ audience?: string, offer?: string }} [overrides]
 */
function instantiate(db, id, { audience, offer } = {}) {
  const tpl = getTemplate(db, id);
  if (!tpl) return null;
  return {
    description: tpl.summary || tpl.goal || tpl.name,
    audience: audience || tpl.audience || "",
    offer: offer || tpl.offer || "",
    leads: [], // operator fills in
    campaign: {
      name: tpl.name,
      goal: tpl.goal,
      tone: tpl.tone,
      summary: tpl.summary,
      steps: tpl.steps,
      branches: tpl.branches
    },
    bookingUrl: tpl.bookingUrl,
    voicemailMessage: tpl.voicemailMessage,
    fromTemplateId: tpl.id
  };
}

module.exports = { listTemplates, getTemplate, createTemplate, saveFromCampaign, deleteTemplate, instantiate, ensureTemplates };
