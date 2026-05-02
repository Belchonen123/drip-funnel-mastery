// HubSpot CRM sync.
//
// Uses a HubSpot Private App access token (simpler than OAuth, scoped to
// crm.objects.contacts read/write + crm.objects.notes write). Set
// HUBSPOT_PRIVATE_APP_TOKEN to enable.
//
// What this syncs:
//   - upsertContact(lead): creates or updates a HubSpot contact by email,
//     stamps a few custom-friendly properties (lifecyclestage, score, etc).
//   - logEngagement(lead, summary): writes a note attached to the contact
//     so reply intent + opt-out events show up on the HubSpot timeline.
//
// Failures are logged + swallowed - never block CRM writes.

const { httpJson } = require("../providerClients");

const BASE = "https://api.hubapi.com";

function isEnabled() {
  return Boolean(String(process.env.HUBSPOT_PRIVATE_APP_TOKEN || "").trim());
}

function authHeader() {
  return `Bearer ${String(process.env.HUBSPOT_PRIVATE_APP_TOKEN).trim()}`;
}

function leadToProperties(lead) {
  const out = {};
  if (lead.email) out.email = lead.email;
  if (lead.name) {
    const parts = String(lead.name).trim().split(/\s+/);
    out.firstname = parts.shift() || lead.name;
    if (parts.length) out.lastname = parts.join(" ");
  }
  if (lead.company) out.company = lead.company;
  if (lead.phone) out.phone = lead.phone;
  if (Number.isFinite(Number(lead.score))) out.hs_lead_status = lead.optedOut ? "UNQUALIFIED" : (Number(lead.score) >= 70 ? "OPEN_DEAL" : "OPEN");
  return out;
}

async function findContactIdByEmail(email) {
  const result = await httpJson(`${BASE}/crm/v3/objects/contacts/search`, {
    method: "POST",
    headers: { authorization: authHeader() },
    body: {
      filterGroups: [{ filters: [{ propertyName: "email", operator: "EQ", value: email }] }],
      properties: ["email"],
      limit: 1
    },
    timeoutMs: 8000
  });
  if (!result.ok) return null;
  const first = (result.json.results || [])[0];
  return first ? first.id : null;
}

/**
 * Upsert a contact by email. Returns { ok, contactId, action: "created"|"updated"|"skipped" }.
 */
async function upsertContact(lead) {
  if (!isEnabled() || !lead || !lead.email) return { ok: false, action: "skipped" };
  const properties = leadToProperties(lead);
  if (!properties.email) return { ok: false, action: "skipped" };

  const existingId = await findContactIdByEmail(lead.email);
  if (existingId) {
    const result = await httpJson(`${BASE}/crm/v3/objects/contacts/${existingId}`, {
      method: "PATCH",
      headers: { authorization: authHeader() },
      body: { properties },
      timeoutMs: 8000
    });
    return { ok: result.ok, contactId: existingId, action: "updated" };
  }
  const result = await httpJson(`${BASE}/crm/v3/objects/contacts`, {
    method: "POST",
    headers: { authorization: authHeader() },
    body: { properties },
    timeoutMs: 8000
  });
  return { ok: result.ok, contactId: result.json && result.json.id, action: result.ok ? "created" : "failed" };
}

/**
 * Write a "note" engagement attached to the lead's contact so reply events
 * show up in the HubSpot activity timeline. Best-effort.
 */
async function logEngagement(lead, summary) {
  if (!isEnabled() || !lead || !lead.email || !summary) return { ok: false };
  const contactId = await findContactIdByEmail(lead.email);
  if (!contactId) return { ok: false, reason: "no contact" };
  const body = {
    properties: {
      hs_note_body: String(summary).slice(0, 5000),
      hs_timestamp: Date.now()
    },
    associations: [{
      to: { id: contactId },
      types: [{ associationCategory: "HUBSPOT_DEFINED", associationTypeId: 202 }] // note->contact
    }]
  };
  const result = await httpJson(`${BASE}/crm/v3/objects/notes`, {
    method: "POST",
    headers: { authorization: authHeader() },
    body,
    timeoutMs: 8000
  });
  return { ok: result.ok, noteId: result.json && result.json.id };
}

module.exports = { isEnabled, upsertContact, logEngagement, findContactIdByEmail };
