// AI lead enrichment via Claude's built-in web_search tool.
//
// Given just a name + company, asks Claude to search the public web and
// return structured firmographic + person data: title, role, location,
// industry, company size, LinkedIn, recent news / triggers we could
// reference in outreach.
//
// Disabled unless AI_WEB_ENRICHMENT=1 AND ANTHROPIC_API_KEY is set.
// Costs ~$0.01 per enrichment (a few web searches + ~1k tokens).

const { httpJson } = require("./providerClients");

const MAX_SEARCHES = Number(process.env.AI_WEB_ENRICHMENT_MAX_SEARCHES || 3);
const STALE_DAYS = Number(process.env.AI_WEB_ENRICHMENT_STALE_DAYS || 30);

function isEnabled() {
  return process.env.AI_WEB_ENRICHMENT === "1" && Boolean(process.env.ANTHROPIC_API_KEY);
}

function isFresh(lead) {
  if (!lead || !lead.lastEnrichmentAt) return false;
  const age = Date.now() - new Date(lead.lastEnrichmentAt).getTime();
  return Number.isFinite(age) && age < STALE_DAYS * 24 * 60 * 60 * 1000;
}

function model() {
  return process.env.ANTHROPIC_MODEL || "claude-sonnet-4-5";
}

/**
 * Find structured public-web facts for a lead. Returns the same shape as
 * the Clearbit enrichment so the existing mergeIntoLead path can fold it
 * in without changes.
 *
 * Returns {} on any failure (best-effort; never throws).
 *
 * @param {{ name?: string, company?: string, email?: string, phone?: string, title?: string, location?: string }} lead
 */
async function enrichByWebSearch(lead) {
  if (!isEnabled() || !lead) return {};
  const name = String(lead.name || "").trim();
  const company = String(lead.company || "").trim();
  // Need at least name+company OR email to have any chance of disambiguating.
  if (!(name && company) && !lead.email) return {};

  const prompt = [
    "Find publicly available professional information about this person/lead.",
    "Use web search to look up their LinkedIn, company website, recent press releases, podcast/blog appearances, etc.",
    "",
    "Return ONLY a JSON object inside a code block. Omit any field you cannot verify - do NOT guess.",
    "",
    "Allowed keys (all optional strings, except where noted):",
    '  { "title": "Head of Marketing",',
    '    "role": "marketing | sales | engineering | product | exec | ops | finance | other",',
    '    "industry": "SaaS",',
    '    "companySize": "50-200" (employee range),',
    '    "location": "Brooklyn, NY",',
    '    "linkedin": "https://www.linkedin.com/in/handle",',
    '    "domain": "company.com",',
    '    "recentNews": "Company raised $5M Series A on Jan 5 2026" (one short fact you could reference in outreach, OR omit),',
    '    "summary": "one short sentence describing the person + company"',
    '  }',
    "",
    "Lead:",
    `  Name:    ${name || "(unknown)"}`,
    `  Company: ${company || "(unknown)"}`,
    lead.email ? `  Email:   ${lead.email}` : "",
    lead.title ? `  Title (already known): ${lead.title}` : "",
    "",
    "Be conservative: if you can't verify a field, omit it. Wrong data is worse than no data."
  ].filter(Boolean).join("\n");

  const result = await httpJson("https://api.anthropic.com/v1/messages", {
    headers: {
      "x-api-key": process.env.ANTHROPIC_API_KEY,
      "anthropic-version": "2023-06-01"
    },
    body: {
      model: model(),
      max_tokens: 2000,
      temperature: 0,
      tools: [{ type: "web_search_20250305", name: "web_search", max_uses: MAX_SEARCHES }],
      messages: [{ role: "user", content: prompt }]
    },
    timeoutMs: 45000
  });
  if (!result.ok) return {};

  // Claude's response is a list of blocks; we want the final text block(s).
  // The web_search tool also produces server_tool_use + web_search_tool_result
  // blocks, but the API integrates those automatically - we just read text.
  const text = (result.json.content || [])
    .filter((b) => b && b.type === "text" && b.text)
    .map((b) => b.text)
    .join("\n")
    .trim();
  if (!text) return {};

  const match = text.match(/\{[\s\S]*\}/);
  if (!match) return {};
  let parsed;
  try { parsed = JSON.parse(match[0]); } catch { return {}; }

  const out = {};
  for (const k of ["title", "role", "industry", "companySize", "location", "linkedin", "domain", "recentNews", "summary"]) {
    if (typeof parsed[k] === "string" && parsed[k].trim()) {
      out[k] = parsed[k].trim().slice(0, 500);
    }
  }
  return out;
}

/**
 * Bulk enrich. Honors STALE_DAYS - skips leads enriched recently.
 * Concurrency capped to be polite to the upstream API.
 */
async function enrichLeadsWeb(leads, { concurrency = 2, force = false } = {}) {
  if (!isEnabled() || !Array.isArray(leads)) return { enabled: false, enriched: 0 };
  const queue = leads.filter((l) => l && (l.name || l.email) && (force || !isFresh(l)));
  let enriched = 0;
  let cursor = 0;
  async function worker() {
    while (cursor < queue.length) {
      const idx = cursor; cursor += 1;
      const lead = queue[idx];
      try {
        const data = await enrichByWebSearch(lead);
        let touched = false;
        const fillIfEmpty = (key) => {
          if (data[key] && !String(lead[key] || "").trim()) {
            lead[key] = data[key]; touched = true;
          }
        };
        for (const k of ["title", "industry", "companySize", "location", "linkedin", "domain"]) {
          fillIfEmpty(k);
        }
        // Always append recentNews + summary into notes (don't overwrite).
        if (data.recentNews) {
          const stamp = new Date().toISOString().slice(0, 10);
          const line = `[${stamp} web] ${data.recentNews}`;
          if (!String(lead.notes || "").includes(data.recentNews)) {
            lead.notes = lead.notes ? `${lead.notes}\n${line}` : line;
            touched = true;
          }
        }
        if (touched) {
          enriched += 1;
          lead.lastEnrichmentAt = new Date().toISOString();
          lead.enrichedBy = "claude_web_search";
        }
      } catch { /* swallow - best effort */ }
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, queue.length) }, worker));
  return { enabled: true, enriched, attempted: queue.length };
}

module.exports = { isEnabled, enrichByWebSearch, enrichLeadsWeb, isFresh, STALE_DAYS };
