// Lead search + filter engine.
//
// One predicate function that accepts the rich query shape used by the
// /api/leads/search endpoint AND by saved segments. Pure - no I/O.
//
// Query shape (every field optional):
//   {
//     q: "free-text" - matches name, email, phone, company, notes, location
//     stage: "Hot lead"
//     stages: ["Hot lead", "Replied"]                 // any-of
//     aiStage: "hot"                                   // exact
//     aiStages: ["hot", "ready"]                       // any-of
//     aiIntent: "evaluate"
//     aiIntents: ["evaluate", "negotiate"]
//     score: { min: 70, max: 100 }
//     timezone: "America/New_York"
//     decisionTimeline: "Q3"
//     hasObjection: "HubSpot"      // case-insensitive substring on objections[]
//     hasCompetitor: "HubSpot"
//     hasReplied: true              // lead.repliedAt set
//     optedOut: false
//     hasEmail: true
//     hasPhone: true
//     tag: "vip"                    // single tag
//     tags: ["vip", "enterprise"]   // any-of
//     repliedAfter: "2026-01-01T00:00:00Z"
//     repliedBefore: "2026-02-01T00:00:00Z"
//     industry: "SaaS"
//   }

function lower(s) {
  return String(s || "").toLowerCase();
}

function listIncludesIgnoreCase(arr, needle) {
  if (!Array.isArray(arr) || !arr.length || !needle) return false;
  const n = lower(needle);
  return arr.some((v) => lower(v).includes(n));
}

function matchesFreeText(lead, q) {
  if (!q) return true;
  const needle = lower(q);
  const haystack = [
    lead.name, lead.email, lead.phone, lead.company, lead.notes,
    lead.title, lead.location, lead.industry, lead.domain
  ].map(lower).join(" ");
  if (haystack.includes(needle)) return true;
  // Also search within tags + objections + competitors + topics.
  if (listIncludesIgnoreCase(lead.tags, q)) return true;
  if (listIncludesIgnoreCase(lead.objections, q)) return true;
  if (listIncludesIgnoreCase(lead.competitors, q)) return true;
  if (listIncludesIgnoreCase(lead.mentionedTopics, q)) return true;
  return false;
}

function inRange(value, range) {
  if (!range || typeof range !== "object") return true;
  const v = Number(value || 0);
  if (Number.isFinite(Number(range.min)) && v < Number(range.min)) return false;
  if (Number.isFinite(Number(range.max)) && v > Number(range.max)) return false;
  return true;
}

function isAnyOf(value, list, fallback) {
  if (Array.isArray(list) && list.length) {
    const target = lower(value);
    return list.some((v) => lower(v) === target);
  }
  if (fallback !== undefined && fallback !== null && fallback !== "") {
    return lower(value) === lower(fallback);
  }
  return true;
}

/**
 * Returns true when `lead` matches the `query`. Empty query == match all.
 */
/**
 * @param {any} lead
 * @param {any} [query]
 */
function matchLead(lead, query = {}) {
  if (!lead) return false;
  if (!query || typeof query !== "object") return true;

  if (!matchesFreeText(lead, query.q)) return false;
  if (!isAnyOf(lead.stage, query.stages, query.stage)) return false;
  if (!isAnyOf(lead.aiStage, query.aiStages, query.aiStage)) return false;
  if (!isAnyOf(lead.aiIntent, query.aiIntents, query.aiIntent)) return false;
  if (!inRange(lead.score, query.score)) return false;

  if (query.timezone) {
    const tz = lead.timezone || lead.replyTimezoneInferred;
    if (lower(tz) !== lower(query.timezone)) return false;
  }
  if (query.decisionTimeline && lower(lead.decisionTimeline).indexOf(lower(query.decisionTimeline)) === -1) return false;
  if (query.industry && lower(lead.industry).indexOf(lower(query.industry)) === -1) return false;

  if (query.hasObjection && !listIncludesIgnoreCase(lead.objections, query.hasObjection)) return false;
  if (query.hasCompetitor && !listIncludesIgnoreCase(lead.competitors, query.hasCompetitor)) return false;

  if (query.hasReplied === true && !lead.repliedAt) return false;
  if (query.hasReplied === false && lead.repliedAt) return false;
  if (query.optedOut === true && !lead.optedOut) return false;
  if (query.optedOut === false && lead.optedOut) return false;
  if (query.hasEmail === true && !lead.email) return false;
  if (query.hasEmail === false && lead.email) return false;
  if (query.hasPhone === true && !lead.phone) return false;
  if (query.hasPhone === false && lead.phone) return false;

  if (query.tag && !listIncludesIgnoreCase(lead.tags, query.tag)) return false;
  if (Array.isArray(query.tags) && query.tags.length) {
    const ltags = (lead.tags || []).map(lower);
    const any = query.tags.some((t) => ltags.includes(lower(t)));
    if (!any) return false;
  }

  if (query.repliedAfter) {
    if (!lead.repliedAt) return false;
    if (new Date(lead.repliedAt).getTime() < new Date(query.repliedAfter).getTime()) return false;
  }
  if (query.repliedBefore) {
    if (!lead.repliedAt) return false;
    if (new Date(lead.repliedAt).getTime() > new Date(query.repliedBefore).getTime()) return false;
  }

  return true;
}

/**
 * @param {any[]} leads
 * @param {any} [query]
 * @param {{ limit?: number, offset?: number }} [opts]
 */
function searchLeads(leads, query = {}, { limit, offset } = {}) {
  const matched = (leads || []).filter((l) => matchLead(l, query));
  const start = Math.max(0, Number(offset || 0));
  const end = Number.isFinite(Number(limit)) ? start + Number(limit) : matched.length;
  return {
    total: matched.length,
    items: matched.slice(start, end),
    offset: start,
    limit: Number.isFinite(Number(limit)) ? Number(limit) : matched.length
  };
}

module.exports = { matchLead, searchLeads };
