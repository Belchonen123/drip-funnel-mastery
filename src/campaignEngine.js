const { httpJson } = require("./providerClients");

const ANTHROPIC_MODEL_DEFAULT = "claude-sonnet-4-5";

function clean(value, fallback) {
  const text = String(value || "").trim();
  return text || fallback;
}

function anthropicModel() {
  return process.env.ANTHROPIC_MODEL || ANTHROPIC_MODEL_DEFAULT;
}

function callAnthropic(payload) {
  return httpJson("https://api.anthropic.com/v1/messages", {
    headers: {
      "x-api-key": process.env.ANTHROPIC_API_KEY,
      "anthropic-version": "2023-06-01"
    },
    body: payload
  });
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

const LEAD_FACING_COPY_RULES = [
  "Lead-facing copy must be based only on the operator prompt, audience, and offer.",
  "Never tell the lead this is a drip, campaign, funnel, CRM workflow, automation, sequence, touch, operator console, generated message, bot, or AI system.",
  "Do not use the placeholder {{campaign.name}} in SMS, email, or call scripts.",
  "Use {{lead.name}} and {{lead.company}} only when they make the message more natural.",
  "Use {{booking.url}} only when asking the lead to book a time.",
  "For calls: write short, interruptible conversation guidance. One or two sentences, then one question. Do not write a long monologue.",
  "For SMS: keep it concise and human. Include 'Reply STOP to opt out.' where appropriate.",
  "For email: put the subject only in the subject key and make the body specific to the prompt."
].join("\n");

function leadSafeText(value) {
  return String(value || "")
    .replaceAll("{{campaign.name}}", "this")
    .replace(/\bdrip\s+funnel\b/gi, "outreach")
    .replace(/\bdrip\s+campaign\b/gi, "outreach")
    .replace(/\bdrip\b/gi, "follow-up")
    .replace(/\bcampaign\b/gi, "offer")
    .replace(/\bfunnel\b/gi, "process")
    .replace(/\bCRM\b/g, "our team")
    .replace(/\bautomation\b/gi, "follow-up")
    .replace(/\bsequence\b/gi, "follow-up")
    .replace(/\btouch\b/gi, "message");
}

function splitEmailSubject(body, fallbackSubject = "") {
  const text = String(body || "").trim();
  const match = text.match(/^Subject:\s*(.+?)(?:\r?\n){1,2}([\s\S]*)$/i);
  if (!match) return { subject: fallbackSubject, body: text };
  return {
    subject: clean(match[1], fallbackSubject),
    body: clean(match[2], text)
  };
}

function normalizeAiCampaign(candidate, fallback) {
  if (!candidate || typeof candidate !== "object") return fallback;
  const steps = Array.isArray(candidate.steps) ? candidate.steps : [];
  let validSteps = steps
    .filter((step) => step && ["email", "sms", "call"].includes(step.channel))
    .slice(0, 30)
    .map((step, index) => {
      const fallbackStep = fallback.steps[index % fallback.steps.length];
      const body = leadSafeText(clean(step.body, fallbackStep.body));
      const cleanEmail = step.channel === "email" ? splitEmailSubject(body, step.subject || fallbackStep.subject || "") : { subject: "", body };
      return {
        channel: step.channel,
        title: leadSafeText(clean(step.title, `Step ${index + 1}`)),
        when: clean(step.when, `Day ${index + 1}`),
        delayMinutes: Number.isFinite(Number(step.delayMinutes)) ? Number(step.delayMinutes) : fallbackStep.delayMinutes,
        subject: step.channel === "email" ? leadSafeText(cleanEmail.subject) : "",
        body: cleanEmail.body,
        html: step.channel === "email" ? leadSafeText(clean(step.html, fallbackStep.html || "")) : ""
      };
    });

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
    "Create a production multi-channel outreach plan as strict JSON.",
    "Return ONLY a single JSON object. No markdown. No code fences. No commentary.",
    "The first character of your response must be { and the last character must be }.",
    "Do not include lead names, phone numbers, or email addresses.",
    "Return keys: name, goal, tone, summary, steps.",
    "The first wave must include a call, an SMS, and an email all with delayMinutes 0.",
    "The call script must ask for or confirm the lead email if missing.",
    "After the immediate first wave, create timed SMS, email, and call follow-ups generated from the operator direction.",
    "steps must include coordinated call, sms, and email actions. Each step needs channel, title, when, delayMinutes, body. Email steps must also include subject and html.",
    "For email steps: put the subject only in the subject key. Do not include a 'Subject:' line in body.",
    "delayMinutes is the number of minutes after launch when that action should execute. Use 0 for every immediate first-wave action.",
    "Generate at least 12 steps total (including the first-wave touches). You can generate up to 30 steps.",
    "",
    LEAD_FACING_COPY_RULES,
    "",
    `Operator direction: ${clean(description, "General outbound outreach")}`,
    `Audience: ${clean(audience, "business prospects")}`,
    `Offer: ${clean(offer, "strategy call")}`
  ].join("\n");

  async function callClaude(temperature) {
    return callAnthropic({
      model: anthropicModel(),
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
    "Rewrite this outreach activity as strict JSON.",
    "Return keys: title, body, subject, html.",
    htmlInstruction,
    "Do not include real phone numbers or email addresses.",
    LEAD_FACING_COPY_RULES,
    "",
    `Channel: ${channel}`,
    `Current title: ${title || ""}`,
    `Current body: ${body || ""}`,
    `Operator prompt: ${campaign && campaign.description ? campaign.description : campaign && campaign.summary ? campaign.summary : ""}`,
    `Audience: ${campaign && campaign.audience ? campaign.audience : ""}`,
    `Offer: ${campaign && campaign.offer ? campaign.offer : ""}`,
    `Lead context: ${lead ? `${lead.name || "Lead"} at ${lead.company || "Company"}` : "Generic lead"}`
  ].join("\n");

  const result = await callAnthropic({
    model: anthropicModel(),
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
    title: leadSafeText(clean(parsed.title, title || "Follow-up")),
    body: leadSafeText(clean(parsed.body, body || "")),
    subject: leadSafeText(clean(parsed.subject, "")),
    html: channel === "email" ? leadSafeText(clean(parsed.html, "")) : ""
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
    "Generate one outreach step as strict JSON only.",
    "Return ONLY a single JSON object. No markdown. No code fences. No commentary.",
    "The first character of your response must be { and the last character must be }.",
    htmlInstruction,
    compliance,
    "You MUST align with the operator direction, audience, and offer. Mention the offer explicitly.",
    LEAD_FACING_COPY_RULES,
    "",
    `Channel: ${channel}`,
    `Instruction: ${clean(instruction, "Write a strong follow-up")}`,
    `Operator direction: ${campaign && campaign.description ? campaign.description : ""}`,
    `Audience: ${campaign && campaign.audience ? campaign.audience : ""}`,
    `Offer: ${campaign && campaign.offer ? campaign.offer : ""}`
  ].join("\n");

  async function callClaude(temperature) {
    return callAnthropic({
      model: anthropicModel(),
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
    title: leadSafeText(clean(parsed.title, `${channel.toUpperCase()} step`)),
    subject: channel === "email" ? leadSafeText(clean(parsed.subject, "")) : "",
    body: leadSafeText(clean(parsed.body, "")),
    html: channel === "email" ? leadSafeText(clean(parsed.html, "")) : ""
  };
}

async function buildCampaign(description, audience, offer) {
  const prompt = clean(description, "Win more qualified conversations from a warm prospect list.");
  const targetAudience = clean(audience, "busy local business owners");
  const coreOffer = clean(offer, "a quick strategy call");
  const tone = inferTone(prompt);
  const goal = inferGoal(prompt);
  const nameSeed = prompt.split(/[.!?]/)[0].replace(/[^a-z0-9 ]/gi, "").trim();
  const name = `${nameSeed || "Offer"} Outreach`;

  const emailOne = `Subject: Following up on ${coreOffer}\n\nHi {{lead.name}},\n\nThe reason I reached out is simple: ${coreOffer} may help ${targetAudience} ${goal}.\n\nIf this is relevant for {{lead.company}}, reply with the best next step and I will send the most useful details.\n\nUnsubscribe: reply STOP and I will close the loop.`;
  const smsOne = `Hi {{lead.name}}, quick follow-up on ${coreOffer}. If ${goal} matters for {{lead.company}}, reply here and I will send the short version. Reply STOP to opt out.`;
  const callScript = `Call {{lead.name}} with a short, natural opening about ${coreOffer}. Say the short version: it may help ${targetAudience} ${goal}. Ask one question, then pause: is this a priority right now, or should I send the details by email? If the lead interrupts, stop and answer directly. Keep every turn under two sentences.`;
  const emailTwo = `Subject: Should I close the loop?\n\nHi {{lead.name}},\n\nI do not want to keep chasing if this is not useful. I reached out because ${coreOffer} may help {{lead.company}} ${goal}.\n\nShould I send the short version, or close this out for now?\n\nUnsubscribe: reply STOP and I will close the loop.`;

  const fallback = {
    name,
    goal,
    tone,
    summary: `Coordinated call, SMS, and email outreach for ${targetAudience} to ${goal}.`,
    generatedBy: "rules",
    steps: [
      {
        channel: "call",
        title: "Immediate discovery call",
        when: "Launch wave - immediately",
        delayMinutes: 0,
        body: callScript
      },
      {
        channel: "sms",
        title: "Immediate SMS opener",
        when: "Launch wave - immediately",
        delayMinutes: 0,
        body: `Hi {{lead.name}}, quick note: ${coreOffer} may be useful if you want to ${goal}. I can send the short version here. Reply STOP to opt out.`
      },
      {
        channel: "email",
        title: "Immediate email opener",
        when: "Launch wave - immediately",
        delayMinutes: 0,
        subject: `Quick note on ${coreOffer}`,
        body: `Hi {{lead.name}},\n\nI am reaching out because ${coreOffer} may help ${targetAudience} ${goal}. If this is relevant for {{lead.company}}, reply with the best next step and I will send the useful details.\n\nUnsubscribe: reply STOP and I will close the loop.`,
        html: ""
      },
      {
        channel: "sms",
        title: "Short SMS follow-up",
        when: "Day 1 - 2 hours after launch",
        delayMinutes: 120,
        body: smsOne
      },
      {
        channel: "email",
        title: "Email recap",
        when: "Day 2 - morning",
        delayMinutes: 1440,
        subject: `Following up on ${coreOffer}`,
        body: emailOne.replace(/^Subject:\s*.+?\n\n/i, ""),
        html: ""
      },
      {
        channel: "email",
        title: "Close-the-loop follow-up",
        when: "Day 4 - morning",
        delayMinutes: 4320,
        subject: "Should I close the loop?",
        body: emailTwo.replace(/^Subject:\s*.+?\n\n/i, ""),
        html: ""
      }
    ]
  };

  if (has(process.env.ANTHROPIC_API_KEY)) {
    return buildWithClaude(description, audience, offer, fallback);
  }
  return fallback;
}

function emailSubjectFor(title, coreOffer) {
  const label = String(title || "").toLowerCase();
  if (label.includes("close")) return `Should I close out ${coreOffer}?`;
  if (label.includes("value")) return `A useful angle on ${coreOffer}`;
  if (label.includes("follow")) return `How this connects to ${coreOffer}`;
  if (label.includes("reactivation")) return `Still worth revisiting ${coreOffer}?`;
  if (label.includes("final")) return `Last note on ${coreOffer}`;
  return `The short version on ${coreOffer}`;
}

function emailBodyFor(title, { coreOffer, targetAudience, goal, prompt }) {
  const label = String(title || "").toLowerCase();
  const unsubscribe = "Unsubscribe: reply STOP and I will close the loop.";
  if (label.includes("close")) {
    return `Hi {{lead.name}},\n\nI am checking once more because ${prompt}.\n\nIf ${coreOffer} could still help {{lead.company}} ${goal}, reply with the best next step and I will send the useful details. If not, no problem - I will close the loop here.\n\n${unsubscribe}`;
  }
  if (label.includes("value")) {
    return `Hi {{lead.name}},\n\nOne useful way to look at this: ${prompt}.\n\nThat is why I am pointing ${targetAudience} toward ${coreOffer} instead of sending a generic follow-up. If this matters for {{lead.company}}, reply with one question and I will answer directly.\n\n${unsubscribe}`;
  }
  if (label.includes("reactivation")) {
    return `Hi {{lead.name}},\n\nCircling back after giving this some breathing room. I originally reached out because ${prompt}.\n\nIf ${coreOffer} is still relevant for {{lead.company}}, reply with where things stand and I will send the most useful next detail. If priorities changed, I can close this out.\n\n${unsubscribe}`;
  }
  if (label.includes("final")) {
    return `Hi {{lead.name}},\n\nLast note from me on this. I reached out because ${prompt}, but I only want to continue if it is actually useful for {{lead.company}}.\n\nReply if you want the next step; otherwise I will close the loop here.\n\n${unsubscribe}`;
  }
  return `Hi {{lead.name}},\n\nQuick recap in case my call or text reached you at a bad time: I reached out because ${prompt}.\n\nFor ${targetAudience}, ${coreOffer} is the next practical step to see whether this can help {{lead.company}} ${goal}. If the timing is right, reply with the best next step and I will send the most useful details.\n\n${unsubscribe}`;
}

function buildCampaignFast(description, audience, offer, desiredSteps = 12) {
  const prompt = clean(description, "Win more qualified conversations from a warm prospect list.");
  const targetAudience = clean(audience, "busy local business owners");
  const coreOffer = clean(offer, "a quick strategy call");
  const tone = inferTone(prompt);
  const goal = inferGoal(prompt);
  const nameSeed = prompt.split(/[.!?]/)[0].replace(/[^a-z0-9 ]/gi, "").trim();
  const name = `${nameSeed || "Offer"} Outreach`;

  const steps = [];
  steps.push({
    channel: "call",
    title: "Immediate discovery call",
    when: "Launch wave - immediately",
    delayMinutes: 0,
    body: `Call {{lead.name}} with a short, natural opening about ${coreOffer}. Say the short version: it may help ${targetAudience} ${goal}. Ask one question, then pause: is this a priority right now, or should I send the details by email? If the lead interrupts, stop and answer directly. Keep every turn under two sentences.`
  });
  steps.push({
    channel: "sms",
    title: "Immediate SMS opener",
    when: "Launch wave - immediately",
    delayMinutes: 0,
    body: `Hi {{lead.name}}, quick note: ${coreOffer} may be useful if you want to ${goal}. Reply here and I will send the short version. Reply STOP to opt out.`
  });
  steps.push({
    channel: "email",
    title: "Immediate email opener",
    when: "Launch wave - immediately",
    delayMinutes: 0,
    subject: `Quick note on ${coreOffer}`,
    body: `Hi {{lead.name}},\n\nI am reaching out because ${coreOffer} may help ${targetAudience} ${goal}. If this is relevant for {{lead.company}}, reply with the best next step and I will send the useful details.\n\nUnsubscribe: reply STOP and I will close the loop.`,
    html: ""
  });

  const schedule = [
    { channel: "sms", delayMinutes: 120, when: "Day 1 - 2 hours after launch", title: "Short SMS follow-up" },
    { channel: "email", delayMinutes: 1440, when: "Day 2 - morning", title: "Email follow-up" },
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
      subject: item.channel === "email" ? emailSubjectFor(item.title, coreOffer) : "",
      body: item.channel === "email"
        ? emailBodyFor(item.title, { coreOffer, targetAudience, goal, prompt })
        : `Hi {{lead.name}}, quick follow-up on ${coreOffer}. Reply here if you want to ${goal}. Reply STOP to opt out.`,
      html: ""
    });
  }

  return {
    name,
    goal,
    tone,
    summary: `Coordinated call, SMS, and email outreach for ${targetAudience} to ${goal}.`,
    generatedBy: "planner",
    steps
  };
}

module.exports = { buildCampaign, buildCampaignFast, rewriteActivityWithClaude, generateStepWithClaude, normalizeAiCampaign, tryJson };
