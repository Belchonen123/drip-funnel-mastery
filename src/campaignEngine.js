const https = require("https");

function clean(value, fallback) {
  const text = String(value || "").trim();
  return text || fallback;
}

function inferTone(description) {
  const lower = description.toLowerCase();
  if (lower.includes("urgent") || lower.includes("limited")) return "direct and high-urgency";
  if (lower.includes("luxury") || lower.includes("premium")) return "polished and consultative";
  if (lower.includes("health") || lower.includes("care")) return "warm and trust-building";
  return "confident and helpful";
}

function inferGoal(description) {
  const lower = description.toLowerCase();
  if (lower.includes("book") || lower.includes("appointment") || lower.includes("demo")) return "book a qualified appointment";
  if (lower.includes("reactivate") || lower.includes("old leads")) return "reactivate dormant leads";
  if (lower.includes("sale") || lower.includes("discount")) return "convert interest into a purchase";
  return "turn cold interest into a live conversation";
}

function has(value) {
  return Boolean(String(value || "").trim());
}

function requestJson(options, payload) {
  return new Promise((resolve) => {
    const req = https.request(options, (res) => {
      const chunks = [];
      res.on("data", (chunk) => chunks.push(chunk));
      res.on("end", () => {
        const raw = Buffer.concat(chunks).toString("utf8");
        let json = {};
        try {
          json = raw ? JSON.parse(raw) : {};
        } catch {
          json = { raw };
        }
        resolve({ ok: res.statusCode >= 200 && res.statusCode < 300, json });
      });
    });
    req.on("error", (error) => resolve({ ok: false, json: { error: error.message } }));
    req.write(JSON.stringify(payload));
    req.end();
  });
}

function normalizeAiCampaign(candidate, fallback) {
  if (!candidate || typeof candidate !== "object") return fallback;
  const steps = Array.isArray(candidate.steps) ? candidate.steps : [];
  let validSteps = steps
    .filter((step) => step && ["email", "sms", "call"].includes(step.channel))
    .slice(0, 30)
    .map((step, index) => ({
      channel: step.channel,
      title: clean(step.title, `Touch ${index + 1}`),
      when: clean(step.when, `Day ${index + 1}`),
      delayMinutes: Number.isFinite(Number(step.delayMinutes)) ? Number(step.delayMinutes) : fallback.steps[index % fallback.steps.length].delayMinutes,
      body: clean(step.body, fallback.steps[index % fallback.steps.length].body)
    }));

  if (validSteps.length < 3) return fallback;
  const firstWave = ["call", "sms", "email"].map((channel) => validSteps.find((step) => step.channel === channel));
  if (firstWave.some((step) => !step)) return fallback;
  for (const step of firstWave) {
    step.delayMinutes = 0;
    step.when = "Launch wave - immediately";
  }
  validSteps = validSteps.sort((a, b) => Number(a.delayMinutes || 0) - Number(b.delayMinutes || 0));
  return {
    name: clean(candidate.name, fallback.name),
    goal: clean(candidate.goal, fallback.goal),
    tone: clean(candidate.tone, fallback.tone),
    summary: clean(candidate.summary, fallback.summary),
    generatedBy: "claude",
    steps: validSteps
  };
}

function parseClaudeText(result) {
  return (result.json.content || []).map((part) => part.text || "").join("\n").trim();
}

function tryJson(text) {
  const match = String(text || "").match(/\{[\s\S]*\}/);
  if (!match) return null;
  try {
    return JSON.parse(match[0]);
  } catch {
    return null;
  }
}

async function buildWithClaude(description, audience, offer, fallback) {
  const prompt = [
    "Create a production drip funnel campaign as strict JSON.",
    "Return ONLY a single JSON object. No markdown. No code fences. No commentary.",
    "The first character of your response must be { and the last character must be }.",
    "Do not include lead names, phone numbers, or email addresses.",
    "Use the placeholders {{lead.name}}, {{lead.company}}, and {{campaign.name}} where personalization is needed.",
    "Return keys: name, goal, tone, summary, steps.",
    "The first wave must include a call, an SMS, and an email all with delayMinutes 0.",
    "The call script must ask for or confirm the lead email if missing.",
    "After the immediate first wave, create a timed drip sequence with SMS and email follow-ups generated from the campaign direction.",
    "steps must include coordinated call, sms, and email touches. Each step needs channel, title, when, delayMinutes, body.",
    "delayMinutes is the number of minutes after campaign launch when that touch should execute. Use 0 for every immediate first-wave touch.",
    "Generate at least 12 steps total (including the first-wave touches). You can generate up to 30 steps.",
    "",
    `Campaign direction: ${clean(description, "General outbound campaign")}`,
    `Audience: ${clean(audience, "business prospects")}`,
    `Offer: ${clean(offer, "strategy call")}`
  ].join("\n");

  async function callClaude(temperature) {
    return requestJson({
      hostname: "api.anthropic.com",
      path: "/v1/messages",
      method: "POST",
      headers: {
        "x-api-key": process.env.ANTHROPIC_API_KEY,
        "anthropic-version": "2023-06-01",
        "content-type": "application/json"
      }
    }, {
      model: process.env.ANTHROPIC_MODEL || "claude-sonnet-4-20250514",
      max_tokens: 2600,
      temperature,
      messages: [{ role: "user", content: prompt }]
    });
  }

  const result = await callClaude(0.7);

  if (!result.ok) return { ...fallback, generatedBy: "rules", aiError: JSON.stringify(result.json) };
  let parsed = tryJson(parseClaudeText(result));
  if (!parsed) {
    const retry = await callClaude(0.2);
    if (!retry.ok) return { ...fallback, generatedBy: "rules", aiError: JSON.stringify(retry.json) };
    parsed = tryJson(parseClaudeText(retry));
  }
  if (!parsed) return { ...fallback, generatedBy: "rules", aiError: "Claude returned no JSON object." };
  return normalizeAiCampaign(parsed, fallback);
}

async function rewriteActivityWithClaude({ channel, title, body, campaign, lead }) {
  if (!has(process.env.ANTHROPIC_API_KEY)) {
    const error = new Error("ANTHROPIC_API_KEY is required to rewrite activities.");
    error.statusCode = 400;
    throw error;
  }
  const htmlInstruction = channel === "email"
    ? "Return an email with subject, body, and html. html must be complete email-safe HTML using inline styles, a clear CTA, and placeholders like {{lead.name}}."
    : "Return plain text only in body. Do not use HTML.";
  const prompt = [
    "Rewrite this drip-funnel activity as strict JSON.",
    "Return keys: title, body, subject, html.",
    htmlInstruction,
    "Do not include real phone numbers or email addresses.",
    "Keep placeholders {{lead.name}}, {{lead.company}}, and {{campaign.name}} where useful.",
    "",
    `Channel: ${channel}`,
    `Current title: ${title || ""}`,
    `Current body: ${body || ""}`,
    `Campaign prompt: ${campaign && campaign.description ? campaign.description : campaign && campaign.summary ? campaign.summary : ""}`,
    `Audience: ${campaign && campaign.audience ? campaign.audience : ""}`,
    `Offer: ${campaign && campaign.offer ? campaign.offer : ""}`,
    `Lead context: ${lead ? `${lead.name || "Lead"} at ${lead.company || "Company"}` : "Generic lead"}`
  ].join("\n");

  const result = await requestJson({
    hostname: "api.anthropic.com",
    path: "/v1/messages",
    method: "POST",
    headers: {
      "x-api-key": process.env.ANTHROPIC_API_KEY,
      "anthropic-version": "2023-06-01",
      "content-type": "application/json"
    }
  }, {
    model: process.env.ANTHROPIC_MODEL || "claude-sonnet-4-20250514",
    max_tokens: 1600,
    temperature: 0.75,
    messages: [{ role: "user", content: prompt }]
  });

  if (!result.ok) {
    const error = new Error(JSON.stringify(result.json));
    error.statusCode = 502;
    throw error;
  }
  const parsed = tryJson(parseClaudeText(result));
  if (!parsed) {
    const error = new Error("Claude did not return editable JSON.");
    error.statusCode = 502;
    throw error;
  }
  return {
    title: clean(parsed.title, title || "Follow-up"),
    body: clean(parsed.body, body || ""),
    subject: clean(parsed.subject, ""),
    html: channel === "email" ? clean(parsed.html, "") : ""
  };
}

async function generateStepWithClaude({ channel, instruction, campaign }) {
  if (!has(process.env.ANTHROPIC_API_KEY)) {
    const error = new Error("ANTHROPIC_API_KEY is required to generate step content.");
    error.statusCode = 400;
    throw error;
  }
  const htmlInstruction = channel === "email"
    ? "Return an email as JSON with keys: title, subject, body, html. html must be complete email-safe HTML with inline styles and a clear CTA button/link. body must be plain text. Use placeholders like {{lead.name}} and {{lead.company}}."
    : "Return JSON with keys: title, body. body must be plain text only. No HTML.";

  const compliance = [
    "Compliance requirements:",
    "- SMS must include 'Reply STOP to opt out.'",
    "- Email must include a one-line unsubscribe note like 'Unsubscribe: reply STOP' or similar (no real links required).",
    "- Do not use deceptive urgency or false claims.",
    "- Do not include real phone numbers or email addresses."
  ].join("\n");

  const prompt = [
    "Generate one drip-funnel step as strict JSON only.",
    "Return ONLY a single JSON object. No markdown. No code fences. No commentary.",
    "The first character of your response must be { and the last character must be }.",
    htmlInstruction,
    compliance,
    "You MUST align with the campaign direction, audience, and offer. Mention the offer explicitly.",
    "Keep placeholders {{lead.name}}, {{lead.company}}, and {{campaign.name}} where useful.",
    "",
    `Channel: ${channel}`,
    `Instruction: ${clean(instruction, "Write a strong follow-up")}`,
    `Campaign direction: ${campaign && campaign.description ? campaign.description : ""}`,
    `Audience: ${campaign && campaign.audience ? campaign.audience : ""}`,
    `Offer: ${campaign && campaign.offer ? campaign.offer : ""}`
  ].join("\n");

  async function callClaude(temperature) {
    return requestJson({
      hostname: "api.anthropic.com",
      path: "/v1/messages",
      method: "POST",
      headers: {
        "x-api-key": process.env.ANTHROPIC_API_KEY,
        "anthropic-version": "2023-06-01",
        "content-type": "application/json"
      }
    }, {
      model: process.env.ANTHROPIC_MODEL || "claude-sonnet-4-20250514",
      max_tokens: 1200,
      temperature,
      messages: [{ role: "user", content: prompt }]
    });
  }

  const result = await callClaude(0.7);

  if (!result.ok) {
    const error = new Error(JSON.stringify(result.json));
    error.statusCode = 502;
    throw error;
  }
  let parsed = tryJson(parseClaudeText(result));
  if (!parsed) {
    const retry = await callClaude(0.2);
    parsed = tryJson(parseClaudeText(retry));
  }
  if (!parsed) {
    const error = new Error("Claude did not return JSON for the step.");
    error.statusCode = 502;
    throw error;
  }
  return {
    title: clean(parsed.title, `${channel.toUpperCase()} touch`),
    subject: channel === "email" ? clean(parsed.subject, "") : "",
    body: clean(parsed.body, ""),
    html: channel === "email" ? clean(parsed.html, "") : ""
  };
}

async function buildCampaign(description, audience, offer) {
  const prompt = clean(description, "Win more qualified conversations from a warm prospect list.");
  const targetAudience = clean(audience, "busy local business owners");
  const coreOffer = clean(offer, "a quick strategy call");
  const tone = inferTone(prompt);
  const goal = inferGoal(prompt);
  const nameSeed = prompt.split(/[.!?]/)[0].replace(/[^a-z0-9 ]/gi, "").trim();
  const name = `${nameSeed || "Omni-touch"} Drip`;

  const emailOne = `Subject: Following up on ${coreOffer}\n\nHi {{lead.name}}, thanks for taking a moment today. The main idea was helping ${targetAudience} ${goal} through ${coreOffer}. What is the best next step on your side?`;
  const smsOne = `Hi {{lead.name}}, thanks for the quick chat. I can send details on ${coreOffer} and help you map out the next step.`;
  const callScript = `You are a ${tone} AI appointment setter. Call {{lead.name}} from {{lead.company}}. Reference ${coreOffer}, ask for or confirm the best email address, ask one discovery question, handle objections briefly, and try to book the next step.`;
  const emailTwo = `Subject: Should I close the loop?\n\nHi {{lead.name}}, I wanted to close the loop on ${coreOffer}. If ${goal} is still useful, I can help you prioritize the next move.`;

  const fallback = {
    name,
    goal,
    tone,
    summary: `A coordinated drip for ${targetAudience} using email, SMS, and AI calls to ${goal}.`,
    generatedBy: "rules",
    steps: [
      {
        channel: "call",
        title: "Immediate AI discovery call",
        when: "Launch wave - immediately",
        delayMinutes: 0,
        body: callScript
      },
      {
        channel: "sms",
        title: "Immediate SMS opener",
        when: "Launch wave - immediately",
        delayMinutes: 0,
        body: `Hi {{lead.name}}, quick note before/after my call: ${coreOffer} may be useful if you want to ${goal}. I can send the short version here.`
      },
      {
        channel: "email",
        title: "Immediate email opener",
        when: "Launch wave - immediately",
        delayMinutes: 0,
        body: `Subject: Quick note on ${coreOffer}\n\nHi {{lead.name}}, I am reaching out because ${coreOffer} may help ${targetAudience} ${goal}. I am also following up by phone and text so you can respond wherever is easiest.`
      },
      {
        channel: "sms",
        title: "Drip SMS follow-up",
        when: "Day 1 - 2 hours after launch",
        delayMinutes: 120,
        body: smsOne
      },
      {
        channel: "email",
        title: "Drip email recap",
        when: "Day 2 - morning",
        delayMinutes: 1440,
        body: emailOne
      },
      {
        channel: "email",
        title: "Close-the-loop follow-up",
        when: "Day 4 - morning",
        delayMinutes: 4320,
        body: emailTwo
      }
    ]
  };

  if (has(process.env.ANTHROPIC_API_KEY)) {
    return buildWithClaude(description, audience, offer, fallback);
  }
  return fallback;
}

function buildCampaignFast(description, audience, offer, desiredSteps = 12) {
  const prompt = clean(description, "Win more qualified conversations from a warm prospect list.");
  const targetAudience = clean(audience, "busy local business owners");
  const coreOffer = clean(offer, "a quick strategy call");
  const tone = inferTone(prompt);
  const goal = inferGoal(prompt);
  const nameSeed = prompt.split(/[.!?]/)[0].replace(/[^a-z0-9 ]/gi, "").trim();
  const name = `${nameSeed || "Omni-touch"} Drip`;

  const steps = [];
  steps.push({
    channel: "call",
    title: "Immediate AI discovery call",
    when: "Launch wave - immediately",
    delayMinutes: 0,
    body: `You are a ${tone} AI appointment setter. Call {{lead.name}} from {{lead.company}}. Reference ${coreOffer}, ask for or confirm the best email address, ask one discovery question, handle objections briefly, and try to book the next step.`
  });
  steps.push({
    channel: "sms",
    title: "Immediate SMS opener",
    when: "Launch wave - immediately",
    delayMinutes: 0,
    body: `Hi {{lead.name}}, quick note before/after my call: ${coreOffer} may be useful if you want to ${goal}. Reply here and I will send the short version.`
  });
  steps.push({
    channel: "email",
    title: "Immediate email opener",
    when: "Launch wave - immediately",
    delayMinutes: 0,
    subject: `Quick note on ${coreOffer}`,
    body: `Subject: Quick note on ${coreOffer}\n\nHi {{lead.name}}, I am reaching out because ${coreOffer} may help ${targetAudience} ${goal}. I am also following up by phone and text so you can respond wherever is easiest.`,
    html: ""
  });

  const schedule = [
    { channel: "sms", delayMinutes: 120, when: "Day 1 - 2 hours after launch", title: "Drip SMS follow-up" },
    { channel: "email", delayMinutes: 1440, when: "Day 2 - morning", title: "Drip email follow-up" },
    { channel: "call", delayMinutes: 2880, when: "Day 3 - business hours", title: "Follow-up call" },
    { channel: "sms", delayMinutes: 4320, when: "Day 4 - morning", title: "Close-the-loop SMS" },
    { channel: "email", delayMinutes: 4320, when: "Day 4 - morning", title: "Close-the-loop email" },
    { channel: "email", delayMinutes: 10080, when: "Day 8 - morning", title: "Value email" },
    { channel: "sms", delayMinutes: 20160, when: "Day 15 - morning", title: "Reactivation SMS" },
    { channel: "email", delayMinutes: 20160, when: "Day 15 - morning", title: "Reactivation email" },
    { channel: "call", delayMinutes: 30240, when: "Day 22 - business hours", title: "Final call attempt" }
  ];
  for (const item of schedule) {
    if (steps.length >= desiredSteps) break;
    steps.push({
      channel: item.channel,
      title: item.title,
      when: item.when,
      delayMinutes: item.delayMinutes,
      subject: item.channel === "email" ? `Following up on ${coreOffer}` : "",
      body: item.channel === "email"
        ? `Subject: Following up on ${coreOffer}\n\nHi {{lead.name}}, quick follow-up on ${coreOffer}. If you want to ${goal}, reply here and I will send the next step.`
        : `Hi {{lead.name}}, quick follow-up on ${coreOffer}. Reply here if you want to ${goal}.`,
      html: ""
    });
  }

  return {
    name,
    goal,
    tone,
    summary: `A coordinated drip for ${targetAudience} using call, SMS, and email to ${goal}.`,
    generatedBy: "template",
    steps
  };
}

module.exports = { buildCampaign, buildCampaignFast, rewriteActivityWithClaude, generateStepWithClaude };
