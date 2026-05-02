// Claude-based lead scoring v2.
//
// The numeric score in src/scoring.js stays - it's deterministic and useful
// for sorting. This module adds two QUALITATIVE labels Claude infers from
// the activity log:
//   - aiStage:  cold | warming | hot | ready | cooling
//   - aiIntent: explore | evaluate | negotiate | stalled | unknown
//
// Disabled unless AI_LEAD_SCORING=1 AND ANTHROPIC_API_KEY is set.
// Failures are swallowed; the numeric score is the source of truth.

const { httpJson } = require("./providerClients");

const STAGES = ["cold", "warming", "hot", "ready", "cooling"];
const INTENTS = ["explore", "evaluate", "negotiate", "stalled", "unknown"];

function isEnabled() {
  return process.env.AI_LEAD_SCORING === "1" && Boolean(process.env.ANTHROPIC_API_KEY);
}

function pickActivities(activities, leadId, limit = 12) {
  return (activities || [])
    .filter((a) => a.leadId === leadId)
    .slice(0, limit)
    .reverse() // oldest first
    .map((a) => {
      const dir = a.status === "received" ? "lead" : "us";
      const text = String(a.body || a.detail || "").slice(0, 240);
      return `[${dir}/${a.channel}/${a.status}] ${text}`;
    })
    .join("\n");
}

/**
 * @param {{ id: string, name?: string, company?: string, optedOut?: boolean, repliedAt?: string, replySentiment?: string }} lead
 * @param {any[]} activities
 * @returns {Promise<{ aiStage: string, aiIntent: string, confidence: number, reason: string } | null>}
 */
async function scoreLeadWithAi(lead, activities) {
  if (!isEnabled() || !lead) return null;
  if (lead.optedOut) {
    return { aiStage: "cooling", aiIntent: "stalled", confidence: 1, reason: "opted out" };
  }
  const history = pickActivities(activities, lead.id);
  if (!history) return null; // nothing to score yet

  const prompt = [
    "You are a B2B sales analyst. Classify a lead based on their recent activity log.",
    "Return ONLY a JSON object with keys: aiStage, aiIntent, confidence (0..1), reason.",
    `aiStage must be one of: ${STAGES.join(", ")}.`,
    `aiIntent must be one of: ${INTENTS.join(", ")}.`,
    "",
    "Definitions:",
    "  cold     - no engagement yet",
    "  warming  - opened/clicked or initial reply, light engagement",
    "  hot      - clear positive signal, asking questions, multiple recent touches",
    "  ready    - explicit buying signal (asking for pricing, demo, contract)",
    "  cooling  - was warm but going silent, or recently negative",
    "  explore  - learning about the offer",
    "  evaluate - comparing options, asking specifics",
    "  negotiate - discussing terms",
    "  stalled  - no movement",
    "  unknown  - not enough signal",
    "",
    `Lead: ${lead.name || ""}${lead.company ? ` at ${lead.company}` : ""}`,
    "Recent activity (oldest first):",
    history
  ].join("\n");

  const result = await httpJson("https://api.anthropic.com/v1/messages", {
    headers: {
      "x-api-key": process.env.ANTHROPIC_API_KEY,
      "anthropic-version": "2023-06-01"
    },
    body: {
      model: process.env.ANTHROPIC_MODEL || "claude-sonnet-4-5",
      max_tokens: 200,
      temperature: 0,
      messages: [{ role: "user", content: prompt }]
    },
    timeoutMs: 12000
  });
  if (!result.ok) return null;
  const text = (result.json.content || []).map((p) => p.text || "").join("").trim();
  const match = text.match(/\{[\s\S]*\}/);
  if (!match) return null;
  let parsed;
  try { parsed = JSON.parse(match[0]); } catch { return null; }

  const aiStage = STAGES.includes(parsed.aiStage) ? parsed.aiStage : "warming";
  const aiIntent = INTENTS.includes(parsed.aiIntent) ? parsed.aiIntent : "unknown";
  const confidence = Number.isFinite(Number(parsed.confidence))
    ? Math.max(0, Math.min(1, Number(parsed.confidence)))
    : 0.5;
  const reason = String(parsed.reason || "").slice(0, 280);
  return { aiStage, aiIntent, confidence, reason };
}

/** Stamp a lead with AI scoring fields. Mutates lead. */
async function applyAiScore(lead, activities) {
  const result = await scoreLeadWithAi(lead, activities);
  if (!result) return null;
  lead.aiStage = result.aiStage;
  lead.aiIntent = result.aiIntent;
  lead.aiConfidence = result.confidence;
  lead.aiReason = result.reason;
  lead.aiScoredAt = new Date().toISOString();
  return result;
}

async function rescoreAllAi(db, { concurrency = 3, limit = 200 } = {}) {
  if (!isEnabled()) return { enabled: false, scored: 0 };
  const queue = (db.leads || []).filter((l) => l.repliedAt || l.lastTouch).slice(0, limit);
  let scored = 0;
  let cursor = 0;
  async function worker() {
    while (cursor < queue.length) {
      const idx = cursor; cursor += 1;
      const lead = queue[idx];
      try {
        const r = await applyAiScore(lead, db.activities);
        if (r) scored += 1;
      } catch { /* swallow */ }
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, queue.length) }, worker));
  return { enabled: true, scored };
}

module.exports = { isEnabled, scoreLeadWithAi, applyAiScore, rescoreAllAi, STAGES, INTENTS };
