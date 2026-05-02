// Lead enrichment.
//
// Hits Clearbit's Person + Company API (or a compatible enrichment endpoint)
// to fill in missing company / title / industry / size / linkedin from just
// an email address.
//
// Disabled unless CLEARBIT_API_KEY is set. Failures fall through silently -
// enrichment is best-effort, never blocks lead import.

const { httpJson } = require("./providerClients");

function has(value) {
  return Boolean(String(value || "").trim());
}

function isEnabled() {
  return has(process.env.CLEARBIT_API_KEY);
}

/**
 * Look up a single email via Clearbit's combined endpoint and return the
 * fields we care about. Returns {} on any failure.
 */
async function enrichByEmail(email) {
  if (!isEnabled() || !email) return {};
  const auth = Buffer.from(`${process.env.CLEARBIT_API_KEY}:`).toString("base64");
  const url = `https://person.clearbit.com/v2/combined/find?email=${encodeURIComponent(email)}`;
  const result = await httpJson(url, {
    method: "GET",
    headers: { authorization: `Basic ${auth}` },
    timeoutMs: 8000
  });
  if (!result.ok || !result.json) return {};
  const person = result.json.person || {};
  const company = result.json.company || {};
  return {
    name: [person.name && person.name.givenName, person.name && person.name.familyName].filter(Boolean).join(" ").trim() || undefined,
    title: (person.employment && person.employment.title) || undefined,
    company: company.name || (person.employment && person.employment.name) || undefined,
    industry: (company.category && company.category.industry) || undefined,
    companySize: company.metrics && company.metrics.employees,
    domain: company.domain,
    linkedin: person.linkedin && person.linkedin.handle ? `https://www.linkedin.com/in/${person.linkedin.handle}` : undefined,
    location: [person.geo && person.geo.city, person.geo && person.geo.country].filter(Boolean).join(", ") || undefined
  };
}

/**
 * Take a list of leads, enrich each that has an email but missing company /
 * title. Mutates and returns the list. Never throws.
 *
 * Concurrency is intentionally low (3) to be polite to the upstream API.
 */
async function enrichLeads(leads, { concurrency = 3 } = {}) {
  if (!isEnabled() || !Array.isArray(leads) || leads.length === 0) {
    return { enabled: isEnabled(), enriched: 0 };
  }
  const queue = leads.filter((l) => l && l.email && (!l.company || !l.title));
  let enriched = 0;
  let cursor = 0;

  async function worker() {
    while (cursor < queue.length) {
      const idx = cursor;
      cursor += 1;
      const lead = queue[idx];
      try {
        const data = await enrichByEmail(lead.email);
        let touched = false;
        if (data.name && !has(lead.name)) { lead.name = data.name; touched = true; }
        if (data.company && !has(lead.company)) { lead.company = data.company; touched = true; }
        if (data.title && !has(lead.title)) { lead.title = data.title; touched = true; }
        if (data.industry && !has(lead.industry)) { lead.industry = data.industry; touched = true; }
        if (data.companySize && !lead.companySize) { lead.companySize = data.companySize; touched = true; }
        if (data.domain && !has(lead.domain)) { lead.domain = data.domain; touched = true; }
        if (data.linkedin && !has(lead.linkedin)) { lead.linkedin = data.linkedin; touched = true; }
        if (data.location && !has(lead.location)) { lead.location = data.location; touched = true; }
        if (touched) {
          enriched += 1;
          lead.enrichedAt = new Date().toISOString();
          lead.enrichedBy = "clearbit";
        }
      } catch { /* swallow - best effort */ }
    }
  }

  await Promise.all(Array.from({ length: Math.min(concurrency, queue.length) }, worker));
  return { enabled: true, enriched };
}

module.exports = { isEnabled, enrichByEmail, enrichLeads };
