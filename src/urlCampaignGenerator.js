// Generate a launchable campaign from a website URL.
//
// Flow:
//   1. Fetch the URL's HTML (with sane size + timeout caps)
//   2. Strip tags down to plain text (reuses src/emailParse.htmlToText)
//   3. Send to Claude with a structured-output prompt
//   4. Validate the result against the existing step schema so the result
//      is launchable directly via POST /api/campaigns
//
// Disabled unless ANTHROPIC_API_KEY is set (the only true requirement).

const { httpJson } = require("./providerClients");
const { htmlToText } = require("./emailParse");
const { validate, schemas } = require("./schemas");

const MAX_HTML_BYTES = 1024 * 1024;
const MAX_TEXT_CHARS = 12_000;

function isEnabled() {
  return Boolean(String(process.env.ANTHROPIC_API_KEY || "").trim());
}

function normalizeHttpUrl(input) {
  const raw = String(input || "").trim();
  if (!raw) return "";
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) return raw;
  return `https://${raw}`;
}

async function fetchUrl(url) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12_000);
  try {
    const response = await fetch(url, {
      method: "GET",
      headers: {
        "user-agent": "DripFunnelMastery/1.0 (+campaign-generator)",
        accept: "text/html,application/xhtml+xml"
      },
      signal: controller.signal,
      redirect: "follow"
    });
    if (!response.ok) {
      const err = new Error(`Fetch failed: ${response.status}`);
      // @ts-ignore augmenting Error
      err.statusCode = 502;
      throw err;
    }
    const ct = (response.headers.get("content-type") || "").toLowerCase();
    if (ct && !ct.includes("text/html") && !ct.includes("text/plain") && !ct.includes("application/xhtml")) {
      const err = new Error(`Unsupported content-type: ${ct}`);
      // @ts-ignore
      err.statusCode = 415;
      throw err;
    }
    const buf = Buffer.from(await response.arrayBuffer());
    if (buf.length > MAX_HTML_BYTES) {
      const err = new Error(`Page too large: ${buf.length} bytes`);
      // @ts-ignore
      err.statusCode = 413;
      throw err;
    }
    return buf.toString("utf8");
  } catch (error) {
    if (error.name === "AbortError") {
      const err = new Error("Page fetch timed out after 12s");
      // @ts-ignore
      err.statusCode = 504;
      throw err;
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

async function askClaudeForCampaign({ url, pageText, audienceHint, offerHint }) {
  const prompt = [
    "You are designing a multi-channel outreach plan for the offer described on the website below.",
    "Return ONLY a JSON object. No markdown, no commentary.",
    "",
    "Required keys:",
    '  campaign: { name, goal, tone, summary, audience, offer, steps[], branches?: { interested?: Step[], declined?: Step[] } }',
    "",
    "steps[] requirements:",
    "  - At least 6, at most 12 entries",
    "  - First wave MUST include exactly one each of channel='call', 'sms', 'email' with delayMinutes=0",
    "  - Each step: { channel: 'call'|'sms'|'email', title, when, delayMinutes, body, subject? (email only), html? (email only) }",
    "  - body MUST use {{lead.name}} and {{lead.company}} placeholders",
    "  - body MUST NOT use {{campaign.name}}.",
    "  - Lead-facing body/subject/call copy must never mention drip, campaign, funnel, CRM, automation, sequence, generated message, bot, or AI system.",
    "  - Call copy must be short and interruptible: one or two sentences, one question, then pause.",
    "  - delayMinutes spaced like: 0, 0, 0, 60, 1440, 2880, 4320, 10080 (immediate -> 1hr -> 1d -> 2d -> 3d -> 1wk)",
    "",
    "branches.interested: 2-3 steps to fire when the lead replies positively (call ASAP + email recap)",
    "branches.declined: 1-2 steps to fire when the lead replies no (re-engage in 30 days)",
    "",
    "Tone should match the website's voice. SMS bodies <=160 chars. Email bodies professional, plain text in body, simple HTML in html.",
    "Add 'Reply STOP to opt out.' to the first SMS for compliance.",
    "",
    `Website URL: ${url}`,
    audienceHint ? `Operator-provided audience hint: ${audienceHint}` : "",
    offerHint ? `Operator-provided offer hint: ${offerHint}` : "",
    "",
    "Page text (the AI's only knowledge of this business):",
    pageText
  ].filter(Boolean).join("\n");

  const result = await httpJson("https://api.anthropic.com/v1/messages", {
    headers: {
      "x-api-key": process.env.ANTHROPIC_API_KEY,
      "anthropic-version": "2023-06-01"
    },
    body: {
      model: process.env.ANTHROPIC_MODEL || "claude-sonnet-4-5",
      max_tokens: 4000,
      temperature: 0.4,
      messages: [{ role: "user", content: prompt }]
    },
    timeoutMs: 45000
  });
  if (!result.ok) {
    const err = new Error(`Claude error: ${result.statusCode}`);
    // @ts-ignore
    err.statusCode = 502;
    throw err;
  }
  const text = (result.json.content || []).map((p) => p.text || "").join("").trim();
  const match = text.match(/\{[\s\S]*\}/);
  if (!match) {
    const err = new Error("Claude returned no JSON object");
    // @ts-ignore
    err.statusCode = 502;
    throw err;
  }
  let parsed;
  try { parsed = JSON.parse(match[0]); }
  catch {
    const err = new Error("Claude returned invalid JSON");
    // @ts-ignore
    err.statusCode = 502;
    throw err;
  }
  return parsed;
}

/**
 * Generate a launchable campaign object from a URL.
 * @param {{ url: string, audienceHint?: string, offerHint?: string }} args
 * @returns {Promise<any>}
 */
async function generateFromUrl({ url, audienceHint = "", offerHint = "" }) {
  if (!isEnabled()) {
    const err = new Error("ANTHROPIC_API_KEY required for URL-based campaign generation");
    // @ts-ignore
    err.statusCode = 400;
    throw err;
  }
  if (!url || typeof url !== "string") {
    const err = new Error("url is required");
    // @ts-ignore
    err.statusCode = 400;
    throw err;
  }
  let parsedUrl;
  try { parsedUrl = new URL(normalizeHttpUrl(url)); }
  catch {
    const err = new Error("Invalid URL");
    // @ts-ignore
    err.statusCode = 400;
    throw err;
  }
  if (!["http:", "https:"].includes(parsedUrl.protocol)) {
    const err = new Error("Only http(s) URLs are supported");
    // @ts-ignore
    err.statusCode = 400;
    throw err;
  }

  const html = await fetchUrl(parsedUrl.toString());
  const text = htmlToText(html).slice(0, MAX_TEXT_CHARS);
  if (text.length < 100) {
    const err = new Error("Page text too short to generate a campaign (likely SPA or empty)");
    // @ts-ignore
    err.statusCode = 422;
    throw err;
  }

  const aiResult = await askClaudeForCampaign({
    url: parsedUrl.toString(),
    pageText: text,
    audienceHint,
    offerHint
  });
  const cobj = (aiResult && aiResult.campaign) || aiResult;
  if (!cobj || !Array.isArray(cobj.steps)) {
    const err = new Error("Claude response missing campaign.steps");
    // @ts-ignore
    err.statusCode = 502;
    throw err;
  }

  // Validate the steps with the same schema launches use, so the result is
  // launchable directly via POST /api/campaigns.
  const validated = validate(schemas.campaignCreate, {
    description: cobj.summary || cobj.goal || `Generated from ${parsedUrl.hostname}`,
    audience: cobj.audience || audienceHint,
    offer: cobj.offer || offerHint,
    leads: [{ name: "Placeholder", phone: "+10000000000" }], // schema requires >=1; UI replaces
    campaign: {
      name: cobj.name || `Generated from ${parsedUrl.hostname}`,
      goal: cobj.goal,
      tone: cobj.tone,
      summary: cobj.summary,
      steps: cobj.steps,
      branches: cobj.branches
    }
  });

  return {
    source: { url: parsedUrl.toString(), fetchedAt: new Date().toISOString() },
    campaign: validated.campaign,
    description: validated.description,
    audience: validated.audience,
    offer: validated.offer
  };
}

module.exports = { generateFromUrl, fetchUrl, isEnabled, normalizeHttpUrl, MAX_HTML_BYTES, MAX_TEXT_CHARS };
