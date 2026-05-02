// Ask Claude for a strict JSON object.
//
// Prefills the assistant turn with `{` so Claude continues the JSON object
// directly instead of prefacing with prose ("Sure, here's the JSON: ...").
// This is the documented Anthropic pattern for "JSON-only output" and
// removes the brittle greedy /\{[\s\S]*\}/ extraction we used to do.
//
// Returns the parsed object or null on any failure (network, non-2xx,
// truncation, parse error). Never throws - callers handle null however they
// already do for graceful degradation.

const { httpJson } = require("./providerClients");

function model() {
  return process.env.ANTHROPIC_MODEL || "claude-sonnet-4-5";
}

/**
 * @param {string} prompt
 * @param {{
 *   maxTokens?: number,
 *   temperature?: number,
 *   timeoutMs?: number,
 *   system?: string
 * }} [opts]
 * @returns {Promise<any | null>}
 */
async function askClaudeJson(prompt, opts = {}) {
  if (!process.env.ANTHROPIC_API_KEY) return null;
  const result = await httpJson("https://api.anthropic.com/v1/messages", {
    headers: {
      "x-api-key": process.env.ANTHROPIC_API_KEY,
      "anthropic-version": "2023-06-01"
    },
    body: {
      model: model(),
      max_tokens: opts.maxTokens || 1200,
      temperature: typeof opts.temperature === "number" ? opts.temperature : 0,
      system: opts.system,
      messages: [
        { role: "user", content: prompt },
        // Prefill the assistant turn so the model continues from `{` instead
        // of writing "Sure! Here's the JSON: ...". Anthropic appends the
        // continuation onto our prefill, so we re-prepend `{` before parse.
        { role: "assistant", content: "{" }
      ]
    },
    timeoutMs: opts.timeoutMs || 12000
  });
  if (!result.ok) return null;
  const continuation = (result.json.content || []).map((p) => p.text || "").join("").trim();
  if (!continuation) return null;
  // Trim anything after the closing brace - some models append commentary
  // even when prefilled. We re-prepend the `{` we sent and slice at the
  // matching `}`.
  const candidate = "{" + continuation;
  const closingIdx = lastBalancedClose(candidate);
  const jsonText = closingIdx >= 0 ? candidate.slice(0, closingIdx + 1) : candidate;
  try { return JSON.parse(jsonText); }
  catch { return null; }
}

// Return the index of the `}` that closes the leading `{`, ignoring braces
// inside string literals. -1 if unbalanced.
function lastBalancedClose(s) {
  let depth = 0;
  let inString = false;
  let escape = false;
  for (let i = 0; i < s.length; i += 1) {
    const ch = s[i];
    if (escape) { escape = false; continue; }
    if (ch === "\\" && inString) { escape = true; continue; }
    if (ch === "\"") { inString = !inString; continue; }
    if (inString) continue;
    if (ch === "{") depth += 1;
    else if (ch === "}") {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

module.exports = { askClaudeJson, lastBalancedClose };
