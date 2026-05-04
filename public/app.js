const state = {
  leads: [],
  lastCampaign: null,
  lastPlanSignature: "",
  planSteps: [],
  planEditMode: false,
  templates: [],
  campaignTemplates: [],
  leadMode: "bulk",
  activityCursor: 0,
  activityNextCursor: 0,
  planGenerationPromise: null,
  crmDb: { campaigns: [], leads: [], activities: [] },
  analytics: null,
  currentView: "builder",
  leadSearch: "",
  leadStageFilter: "",
  leadSearchResults: null,
  leadSearchTotal: 0,
  selectedLeadIds: new Set(),
  segments: [],
  activeSegmentId: "",
  leadSortDesc: true,
  dnc: [],
  invalidStepIndex: -1,
  planBusy: false,
  lastAutoFillUsedFallback: false,
  branches: { interested: [], declined: [] },
  currentActivityVariants: [],
  currentLeadDetail: null,
  latestSettings: null,
  latestProviderStatus: null
};

const $ = (selector) => document.querySelector(selector);
const ADMIN_TOKEN_KEY = "dripFunnelAdminToken";
const COMMAND_HEADER_COLLAPSED_KEY = "dripFunnelCommandHeaderCollapsed";
const SIDEBAR_COLLAPSED_KEY = "dripFunnelSidebarCollapsed";
let planBusyTimer = null;
let planBusyStartedAt = 0;

const PLAN_PROGRESS_STEPS = [
  "Reading the campaign direction, audience, offer, and any URL/context you provided.",
  "Choosing the outbound strategy: first touch, follow-up angles, and conversion goal.",
  "Designing the channel cadence across AI call, SMS, email, CRM tasks, and wait times.",
  "Drafting the AI call opener with objection handling, qualification questions, and CTA.",
  "Writing SMS touches with short copy, reply prompts, STOP language, and timing labels.",
  "Writing email subjects, preview-safe body copy, HTML where needed, and unsubscribe language.",
  "Building interested and declined reply paths so replies can trigger the next automation.",
  "Checking booking link placeholders, selected Retell agent, lead intake, and merge-safe CRM fields.",
  "Scoring the touch map for missing body copy, weak CTAs, repeated messages, and channel balance.",
  "Preparing the launch payload so the reviewed plan can queue cleanly without sending early.",
  "Rendering the Touch map, recommendations, branch editor, and CRM-ready campaign summary."
];

const KANBAN_GROUPS = [
  { label: "Queued", stage: "Queued" },
  { label: "In sequence", stage: "In sequence" },
  { label: "Replied", stage: "Replied" },
  { label: "Hot", stage: "Hot lead" },
  { label: "Engaged", stage: "Engaged" },
  { label: "Opted out", stage: "Opted out" }
];

function formatElapsed(ms) {
  const seconds = Math.max(0, Math.floor(Number(ms || 0) / 1000));
  const minutes = Math.floor(seconds / 60);
  return `${minutes}:${String(seconds % 60).padStart(2, "0")}`;
}

function updatePlanProgress(label = "Generating plan") {
  const timer = $("#planProgressTimer");
  const text = $("#planProgressText");
  const title = $("#planProgressTitle");
  const stepsList = $("#planProgressSteps");
  const elapsed = Date.now() - planBusyStartedAt;
  const seconds = Math.floor(elapsed / 1000);
  if (timer) timer.textContent = formatElapsed(elapsed);
  document.querySelectorAll("[data-button-timer]").forEach((node) => {
    node.textContent = formatElapsed(elapsed);
  });
  if (title) title.textContent = label;
  if (text) {
    const messages = [
      "Mastery is turning your brief into a complete operator-ready sequence.",
      "The generator is coordinating copy, timing, branches, CRM fields, and launch safety checks.",
      "This is the heavy part: writing a multi-step funnel, then checking it for usable next actions.",
      "Still working. The app is assembling the Touch map and polishing the launch-ready details."
    ];
    text.textContent = messages[Math.min(messages.length - 1, Math.floor(seconds / 8))];
  }
  if (stepsList) {
    const activeIndex = Math.min(PLAN_PROGRESS_STEPS.length - 1, Math.floor(seconds / 4));
    stepsList.innerHTML = PLAN_PROGRESS_STEPS.map((step, index) => {
      const status = index < activeIndex ? "done" : index === activeIndex ? "active" : "queued";
      const label = status === "done" ? "Done" : status === "active" ? "Now" : "Next";
      return `<li class="${status}"><span>${label}</span>${escapeHtml(step)}</li>`;
    }).join("");
  }
}

function setPlanBusy(isBusy, label = "Generating plan") {
  state.planBusy = Boolean(isBusy);
  const progress = $("#planProgress");
  for (const button of [$("#previewCampaign"), $("#launchCampaign"), $("#launchCampaignTop"), $("#aiGenerateAll")]) {
    if (!button) continue;
    button.disabled = state.planBusy;
    button.setAttribute("aria-disabled", state.planBusy ? "true" : "false");
  }
  if (state.planBusy) {
    if (!planBusyStartedAt) planBusyStartedAt = Date.now();
    if (progress) progress.classList.remove("hidden");
    updatePlanProgress(label);
    clearInterval(planBusyTimer);
    planBusyTimer = setInterval(() => updatePlanProgress(label), 1000);
  } else {
    clearInterval(planBusyTimer);
    planBusyTimer = null;
    planBusyStartedAt = 0;
    if (progress) progress.classList.add("hidden");
  }
  const preview = $("#previewCampaign");
  if (preview) {
    if (state.planBusy) {
      preview.classList.add("is-loading");
      preview.setAttribute("aria-busy", "true");
      preview.innerHTML = `<span class="btn-dots" aria-hidden="true"></span> ${escapeHtml(label)} <small data-button-timer>0:00</small>`;
    } else {
      preview.classList.remove("is-loading");
      preview.removeAttribute("aria-busy");
      preview.textContent = "Generate plan";
    }
  }
}

function escapeHtml(value) {
  return String(value || "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

function lineBreaks(value) {
  return escapeHtml(value).replaceAll("\n", "<br>");
}

const CHANNEL_LABELS = {
  call: "Call",
  sms: "SMS",
  email: "Email"
};

function channelLabel(channel) {
  return CHANNEL_LABELS[channel] || "Touch";
}

function channelTitle(channel, index, currentTitle = "") {
  const label = channelLabel(channel);
  const fallbackNumber = Number.isFinite(Number(index)) ? Number(index) + 1 : "";
  const match = String(currentTitle || "").match(/^(call|sms|email)\s*(\d+)?\s*[-:]\s*(.+)$/i);
  if (match) {
    const number = match[2] || fallbackNumber;
    return `${label}${number ? ` ${number}` : ""} - ${match[3].trim()}`;
  }
  if (/immediate/i.test(currentTitle) && Number(index) < 3) {
    if (channel === "call") return "Immediate AI discovery call";
    if (channel === "sms") return "Immediate SMS opener";
    return "Immediate email opener";
  }
  return `${label}${fallbackNumber ? ` ${fallbackNumber}` : ""} - Touch`;
}

function channelBody(channel) {
  const brief = currentBrief();
  const offer = brief.offer.trim() || "the offer";
  const audience = brief.audience.trim() || "your team";
  const description = brief.description.trim() || "this campaign";

  if (channel === "call") {
    return `Call {{lead.name}} from {{lead.company}}. Reference ${offer}, confirm the best email address, ask one discovery question tied to ${description}, and book the next step.`;
  }
  if (channel === "sms") {
    return `Hi {{lead.name}}, quick note on ${offer}. Is this worth a quick look for {{lead.company}}? Reply YES and I will send the short version.`;
  }
  return `Hi {{lead.name}},\n\nI am reaching out because ${offer} may help ${audience}. I am also following up by phone and text so you can respond wherever is easiest.\n\nWorth a quick look?`;
}

function channelSubject(channel) {
  if (channel !== "email") return "";
  const offer = currentBrief().offer.trim() || "the offer";
  return `Quick note on ${offer}`;
}

function channelHtml(channel, body) {
  if (channel !== "email") return "";
  return `<p>${escapeHtml(String(body || "").trim()).replace(/\n{2,}/g, "</p><p>").replace(/\n/g, "<br>")}</p>`;
}

function splitEmailSubject(body, fallbackSubject = "") {
  const text = String(body || "").trim();
  const match = text.match(/^Subject:\s*(.+?)(?:\r?\n){1,2}([\s\S]*)$/i);
  if (!match) return { subject: fallbackSubject, body: text };
  return {
    subject: String(match[1] || fallbackSubject).trim(),
    body: String(match[2] || "").trim()
  };
}

function campaignEmailFallback(step, index) {
  const brief = currentBrief();
  const offer = brief.offer.trim() || "the next step";
  const audience = brief.audience.trim() || "busy business owners";
  const direction = brief.description.trim() || "this campaign";
  const label = `${step.title || ""} ${step.when || ""}`.toLowerCase();
  const unsubscribe = "Unsubscribe: reply STOP and I will close the loop.";
  const angles = [
    {
      test: /immediate|opener|launch/,
      subject: `Quick context on ${offer}`,
      body: `Hi {{lead.name}},\n\nI am reaching out because ${direction}. For ${audience}, ${offer} can be a practical next step if the timing is right.\n\nI am also following up by AI call and SMS so you can respond wherever is easiest. Worth a quick look?\n\n${unsubscribe}`
    },
    {
      test: /recap|day 2|follow-up/,
      subject: `How this connects to ${offer}`,
      body: `Hi {{lead.name}},\n\nQuick recap in case my call or text reached you at a bad time: I reached out because ${direction}.\n\nFor ${audience}, ${offer} is the next practical step to see whether this can help {{lead.company}}. If the timing is right, reply with the best next step and I will send the most useful details.\n\n${unsubscribe}`
    },
    {
      test: /close|loop|day 4/,
      subject: `Should I close this out?`,
      body: `Hi {{lead.name}},\n\nI am checking once more because ${direction}.\n\nIf ${offer} could still help {{lead.company}}, reply with the best next step and I will send the useful details. If not, no problem - I will close the loop here.\n\n${unsubscribe}`
    },
    {
      test: /value|day 8/,
      subject: `A useful angle on ${offer}`,
      body: `Hi {{lead.name}},\n\nOne useful way to look at this: ${direction}.\n\nThat is why I am pointing ${audience} toward ${offer} instead of sending a generic follow-up. If this matters for {{lead.company}}, reply with one question and I will answer directly.\n\n${unsubscribe}`
    },
    {
      test: /reactivation|day 15/,
      subject: `Still worth revisiting ${offer}?`,
      body: `Hi {{lead.name}},\n\nCircling back after giving this some breathing room. I originally reached out because ${direction}.\n\nIf ${offer} is still relevant for {{lead.company}}, reply with where things stand and I will send the most useful next detail. If priorities changed, I can close this out.\n\n${unsubscribe}`
    },
    {
      test: /final|last|day 22/,
      subject: `Last note on ${offer}`,
      body: `Hi {{lead.name}},\n\nLast note from me on this. I reached out because ${direction}, but I only want to continue if it is actually useful for {{lead.company}}.\n\nReply if you want the next step; otherwise I will close the loop here.\n\n${unsubscribe}`
    }
  ];
  const angle = angles.find((item) => item.test.test(label)) || angles[index % angles.length];
  return {
    subject: angle.subject,
    body: angle.body,
    html: channelHtml("email", angle.body)
  };
}

function ensureChannelDrafts(step) {
  if (!step.channelDrafts) step.channelDrafts = {};
  return step.channelDrafts;
}

function saveChannelDraft(step, channel) {
  if (!channel) return;
  ensureChannelDrafts(step)[channel] = {
    title: step.title || "",
    body: step.body || "",
    subject: step.subject || "",
    html: step.html || ""
  };
}

function applyChannelDraft(step, nextChannel, index, previousTitle = "") {
  const saved = ensureChannelDrafts(step)[nextChannel];
  if (saved) {
    step.title = saved.title || channelTitle(nextChannel, index, previousTitle);
    step.body = saved.body || channelBody(nextChannel);
    step.subject = nextChannel === "email" ? saved.subject || channelSubject(nextChannel) : "";
    step.html = nextChannel === "email" ? saved.html || channelHtml(nextChannel, step.body) : "";
    return;
  }

  step.title = channelTitle(nextChannel, index, previousTitle);
  step.body = channelBody(nextChannel);
  step.subject = channelSubject(nextChannel);
  step.html = channelHtml(nextChannel, step.body);
}

function leadTemplate(lead = {}) {
  const template = $("#leadTemplate").content.cloneNode(true);
  const row = template.querySelector(".lead-row");
  row.querySelector('[data-field="name"]').value = lead.name || "";
  row.querySelector('[data-field="company"]').value = lead.company || "";
  row.querySelector('[data-field="email"]').value = lead.email || "";
  row.querySelector('[data-field="phone"]').value = lead.phone || "";
  row.querySelector("button").addEventListener("click", () => {
    row.remove();
    if (!$("#leadList").children.length) addLead();
  });
  return row;
}

function addLead(lead) {
  $("#leadList").appendChild(leadTemplate(lead));
}

function ensureSingleLeadRow() {
  const current = collectLeads();
  $("#leadList").innerHTML = "";
  addLead(current[0] || {});
}

function setLeadMode(mode) {
  state.leadMode = mode === "single" ? "single" : "bulk";
  const bulk = state.leadMode === "bulk";
  $("#leadModeBulk").classList.toggle("is-active", bulk);
  $("#leadModeBulk").setAttribute("aria-selected", bulk ? "true" : "false");
  $("#leadModeSingle").classList.toggle("is-active", !bulk);
  $("#leadModeSingle").setAttribute("aria-selected", !bulk ? "true" : "false");
  $("#addLead").disabled = !bulk;
  const csv = document.querySelector(".csv-import");
  if (csv) csv.classList.toggle("hidden", !bulk);
  if (!bulk) ensureSingleLeadRow();
}

function collectLeads() {
  return [...$("#leadList").children].map((row) => ({
    name: row.querySelector('[data-field="name"]').value,
    company: row.querySelector('[data-field="company"]').value,
    email: row.querySelector('[data-field="email"]').value,
    phone: row.querySelector('[data-field="phone"]').value
  })).filter((lead) => lead.name || lead.company || lead.email || lead.phone);
}

function normalizePhone(value) {
  return String(value || "").replace(/\D/g, "");
}

function normalizeEmail(value) {
  return String(value || "").trim().toLowerCase();
}

function isSuppressedLead(lead) {
  return Boolean(lead?.optedOut) || /opted out|suppressed|do not contact/i.test(String(lead?.stage || lead?.nextAction || ""));
}

function findSuppressedLeadMatches(leads) {
  const crmLeads = Array.isArray(state.crmDb?.leads) ? state.crmDb.leads : [];
  const suppressed = crmLeads.filter(isSuppressedLead);
  return leads.map((lead) => {
    const phone = normalizePhone(lead.phone);
    const email = normalizeEmail(lead.email);
    const match = suppressed.find((item) => {
      const samePhone = phone && normalizePhone(item.phone) === phone;
      const sameEmail = email && normalizeEmail(item.email) === email;
      return samePhone || sameEmail;
    });
    return match ? { input: lead, match } : null;
  }).filter(Boolean);
}

function suppressedLeadMessage(matches) {
  const names = matches.slice(0, 5).map(({ input, match }) => {
    const label = input.name || match.name || input.phone || input.email || "Unnamed lead";
    return `${label} is on the suppression / opt-out list`;
  });
  const extra = matches.length > names.length ? `\n\n${matches.length - names.length} more suppressed lead(s) were also blocked.` : "";
  return `${names.join("\n")}${extra}\n\nNo call, SMS, or email will be sent to opted-out leads. Use a different lead or remove the suppression intentionally from the CRM first.`;
}

function blockSuppressedLaunch(leads) {
  const matches = findSuppressedLeadMatches(leads);
  if (!matches.length) return false;
  notify(suppressedLeadMessage(matches), { type: "error", title: "Lead is opted out" });
  return true;
}

function selectedRetellAgentId() {
  return String($("#retellAgent")?.value || "").trim();
}

function isPhoneDefaultAgent(agent) {
  return Boolean(agent?.isPhoneDefault || agent?.isOutboundDefault);
}

function recommendedPromptAgent(agents = []) {
  return agents.find((agent) => !isPhoneDefaultAgent(agent)) || agents[0] || null;
}

function requireRetellAgentForLiveCalls() {
  const agentId = selectedRetellAgentId();
  if (agentId) return agentId;
  notify("No published Retell base agent is loaded yet. Check the Retell API key in Settings, then refresh so Mastery can auto-select a base caller and sync this campaign's script before launch.", {
    title: "Retell agent unavailable",
    type: "error"
  });
  return "";
}

function parseCsv(text) {
  const rows = [];
  let row = [];
  let cell = "";
  let quoted = false;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    const next = text[index + 1];
    if (char === '"' && quoted && next === '"') {
      cell += '"';
      index += 1;
    } else if (char === '"') {
      quoted = !quoted;
    } else if (char === "," && !quoted) {
      row.push(cell.trim());
      cell = "";
    } else if ((char === "\n" || char === "\r") && !quoted) {
      if (char === "\r" && next === "\n") index += 1;
      row.push(cell.trim());
      if (row.some(Boolean)) rows.push(row);
      row = [];
      cell = "";
    } else {
      cell += char;
    }
  }
  row.push(cell.trim());
  if (row.some(Boolean)) rows.push(row);
  return rows;
}

function normalizeHeader(value) {
  return String(value || "").toLowerCase().replace(/[^a-z0-9]/g, "");
}

function headerIndex(headers, names) {
  const normalized = headers.map(normalizeHeader);
  return normalized.findIndex((header) => names.includes(header));
}

function rowsToLeads(rows) {
  if (rows.length < 2) return [];
  const headers = rows[0];
  const indexes = {
    name: headerIndex(headers, ["name", "fullname", "leadname", "contact", "contactname"]),
    company: headerIndex(headers, ["company", "business", "organization", "org"]),
    email: headerIndex(headers, ["email", "emailaddress", "mail"]),
    phone: headerIndex(headers, ["phone", "phonenumber", "mobile", "cell", "telephone"])
  };
  return rows.slice(1).map((row, index) => ({
    name: indexes.name >= 0 ? row[indexes.name] : `Lead ${index + 1}`,
    company: indexes.company >= 0 ? row[indexes.company] : "",
    email: indexes.email >= 0 ? row[indexes.email] : "",
    phone: indexes.phone >= 0 ? row[indexes.phone] : ""
  })).filter((lead) => lead.name || lead.company || lead.email || lead.phone);
}

function importLeads(leads) {
  const existing = collectLeads();
  const byKey = new Map();
  for (const lead of [...existing, ...leads]) {
    const key = (lead.email || lead.phone || `${lead.name}-${lead.company}`).toLowerCase();
    if (!key.trim()) continue;
    byKey.set(key, lead);
  }
  $("#leadList").innerHTML = "";
  for (const lead of byKey.values()) addLead(lead);
  if (!$("#leadList").children.length) addLead();
  $("#csvImportNote").textContent = `Imported ${leads.length} rows. ${byKey.size} unique leads are staged. Nothing sends until Launch (then each lead gets queued touches and the server runs the drip in the background).`;
}

function splitPills(value) {
  return String(value || "")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

function leadSearchPayload() {
  const payload = { limit: 50, offset: 0 };
  const q = ($("#leadSearch")?.value || "").trim();
  const stage = $("#leadStageFilter")?.value || "";
  const aiStage = $("#leadAiStageFilter")?.value || "";
  const aiIntent = $("#leadAiIntentFilter")?.value || "";
  const scoreMin = $("#leadScoreMin")?.value;
  const scoreMax = $("#leadScoreMax")?.value;
  const industry = ($("#leadIndustryFilter")?.value || "").trim();
  const tags = splitPills($("#leadTagsFilter")?.value || "");
  const replied = $("#leadHasReplied")?.value || "";
  const contact = $("#leadContactFilter")?.value || "";
  if (q) payload.q = q;
  if (stage) payload.stages = [stage];
  if (aiStage) payload.aiStages = [aiStage];
  if (aiIntent) payload.aiIntents = [aiIntent];
  if (scoreMin || scoreMax) payload.score = {
    min: scoreMin ? Number(scoreMin) : 0,
    max: scoreMax ? Number(scoreMax) : 100
  };
  if (industry) payload.industry = industry;
  if (tags.length) payload.tags = tags;
  if (replied) payload.hasReplied = replied === "true";
  if (contact === "email") payload.hasEmail = true;
  if (contact === "phone") payload.hasPhone = true;
  return payload;
}

function hasActiveLeadFilters() {
  const payload = leadSearchPayload();
  return Object.keys(payload).some((key) => !["limit", "offset"].includes(key));
}

async function runLeadSearch() {
  const payload = leadSearchPayload();
  if (!hasActiveLeadFilters()) {
    state.leadSearchResults = null;
    state.leadSearchTotal = 0;
    state.activeSegmentId = "";
    renderLeadsTable(state.crmDb.leads || []);
    return;
  }
  const result = await api("/api/leads/search", {
    method: "POST",
    body: JSON.stringify(payload),
    skipAuthPrompt: true
  });
  state.leadSearchResults = Array.isArray(result.items) ? result.items : [];
  state.leadSearchTotal = Number(result.total || state.leadSearchResults.length);
  state.selectedLeadIds.clear();
  renderLeadsTable(state.crmDb.leads || []);
}

function clearLeadFilters() {
  for (const id of ["leadSearch", "leadStageFilter", "leadAiStageFilter", "leadAiIntentFilter", "leadScoreMin", "leadScoreMax", "leadIndustryFilter", "leadTagsFilter", "leadHasReplied", "leadContactFilter"]) {
    const input = document.getElementById(id);
    if (input) input.value = "";
  }
  state.leadSearch = "";
  state.leadStageFilter = "";
  state.leadSearchResults = null;
  state.leadSearchTotal = 0;
  state.activeSegmentId = "";
  renderLeadsTable(state.crmDb.leads || []);
}

function badge(channel) {
  return `<span class="badge ${escapeHtml(channel)}">${escapeHtml(channel)}</span>`;
}

function titleCase(value) {
  return String(value || "")
    .replace(/[_-]+/g, " ")
    .replace(/\b\w/g, (char) => char.toUpperCase());
}

function percent(value) {
  return `${Math.round(Number(value || 0) * 100)}%`;
}

function compactDate(value) {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return date.toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

function relativeDate(value) {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  const diff = date.getTime() - Date.now();
  const abs = Math.abs(diff);
  const units = [
    ["day", 24 * 60 * 60 * 1000],
    ["hour", 60 * 60 * 1000],
    ["minute", 60 * 1000]
  ];
  for (const [unit, size] of units) {
    if (abs >= size || unit === "minute") {
      const amount = Math.max(1, Math.round(abs / size));
      return diff >= 0 ? `in ${amount} ${unit}${amount === 1 ? "" : "s"}` : `${amount} ${unit}${amount === 1 ? "" : "s"} ago`;
    }
  }
  return compactDate(value);
}

function formatDuration(ms) {
  const totalSeconds = Math.max(0, Math.round(Number(ms || 0) / 1000));
  if (!totalSeconds) return "";
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = String(totalSeconds % 60).padStart(2, "0");
  return `${minutes}:${seconds}`;
}

function callSentimentClass(value) {
  const text = String(value || "").toLowerCase();
  if (text.includes("positive") || text.includes("success")) return "chip-green";
  if (text.includes("negative") || text.includes("fail")) return "chip-red";
  if (text.includes("voicemail")) return "chip-amber";
  return "";
}

function chipClass(value) {
  const text = String(value || "").toLowerCase();
  if (["hot", "ready", "negotiate", "evaluate"].includes(text)) return "chip-green";
  if (["warming", "explore"].includes(text)) return "chip-indigo";
  if (["cooling", "stalled"].includes(text)) return "chip-amber";
  if (["opted out", "optout", "lost"].includes(text)) return "chip-red";
  return "chip-blue";
}

function aiChips(lead) {
  const chips = [];
  if (lead.aiStage) {
    chips.push(`<span class="chip ${chipClass(lead.aiStage)}" title="${escapeHtml(lead.aiReason || `Confidence ${Math.round(Number(lead.aiConfidence || 0) * 100)}%`)}">${escapeHtml(titleCase(lead.aiStage))}</span>`);
  }
  if (lead.aiIntent) {
    chips.push(`<span class="chip ${chipClass(lead.aiIntent)}" title="${escapeHtml(lead.aiReason || `Confidence ${Math.round(Number(lead.aiConfidence || 0) * 100)}%`)}">${escapeHtml(titleCase(lead.aiIntent))}</span>`);
  }
  return chips.join(" ") || `<span class="chip">Unscored</span>`;
}

function renderStatus(status) {
  state.latestProviderStatus = status || {};
  $("#providerStatus").innerHTML = Object.entries(status).map(([key, value]) => (
    `<span class="status-pill ${value.ready ? "live" : "blocked"}"><strong>${escapeHtml(key)}</strong><small>${escapeHtml(value.status)}</small></span>`
  )).join("");
}

function aiProviderReady() {
  const status = state.latestProviderStatus || (state.latestSettings && state.latestSettings.status) || {};
  return Boolean(status.ai && status.ai.ready);
}

const INTEGRATIONS = [
  {
    label: "Slack",
    key: "SLACK_WEBHOOK_URL",
    inputLabel: "Slack webhook URL",
    placeholder: "https://hooks.slack.com/services/...",
    help: "Send campaign and reply events into a Slack channel."
  },
  {
    label: "Calendar",
    key: "CALENDAR_BOOKING_URL",
    inputLabel: "Booking link",
    placeholder: "https://cal.com/team/intro",
    publicValue: true,
    help: "Used when a step includes {{booking.url}}."
  },
  {
    label: "HubSpot",
    key: "HUBSPOT_PRIVATE_APP_TOKEN",
    inputLabel: "HubSpot private app token",
    placeholder: "pat-...",
    help: "Sync leads and activity into HubSpot."
  },
  {
    label: "SendGrid Inbound",
    key: "SENDGRID_INBOUND_SECRET",
    inputLabel: "SendGrid inbound webhook secret",
    placeholder: "shared secret",
    help: "Verify inbound email reply webhooks."
  },
  {
    label: "Telnyx Inbound",
    key: "TELNYX_INBOUND_SECRET",
    inputLabel: "Telnyx inbound webhook secret",
    placeholder: "shared secret",
    help: "Verify inbound SMS reply webhooks."
  },
  {
    label: "Retell Webhook",
    key: "RETELL_WEBHOOK_SECRET",
    inputLabel: "Retell webhook secret",
    placeholder: "shared secret",
    help: "Verify call result webhooks from Retell."
  }
];

function renderIntegrationStatus(configured = {}, publicValues = {}) {
  const root = $("#integrationStatusPanel");
  if (!root) return;
  root.innerHTML = INTEGRATIONS.map((item) => `
    <article class="integration-card" data-integration-key="${escapeHtml(item.key)}">
      <div>
        <strong>${escapeHtml(item.label)}</strong>
        <p>${escapeHtml(item.help)}</p>
        ${item.publicValue && publicValues[item.key] ? `<small>${escapeHtml(publicValues[item.key])}</small>` : ""}
      </div>
      <div class="integration-actions">
        <span class="chip ${configured[item.key] ? "chip-green" : ""}">${configured[item.key] ? "Connected" : "Not configured"}</span>
        <button class="secondary mini" type="button" data-configure-integration="${escapeHtml(item.key)}">${configured[item.key] ? "Update" : "Configure"}</button>
      </div>
    </article>
  `).join("");
  root.querySelectorAll("[data-configure-integration]").forEach((button) => {
    button.addEventListener("click", () => configureIntegration(button.dataset.configureIntegration));
  });
}

function applySettings(settings) {
  state.latestSettings = settings;
  renderStatus(settings.status);
  const ready = Object.entries(settings.status || {})
    .map(([key, value]) => `${key}: ${value.ready ? "live" : "needs setup"}`)
    .join(" / ");
  $("#settingsSummary").textContent = ready || "Provider status unavailable.";
  const values = settings.publicValues || {};
  for (const [key, value] of Object.entries(values)) {
    const input = document.getElementById(key) || (key === "CALENDAR_BOOKING_URL" ? document.getElementById("bookingUrl") : null);
    if (input) input.value = value || "";
  }
  const configured = settings.configured || {};
  for (const key of ["RESEND_API_KEY", "ANTHROPIC_API_KEY", "TELNYX_API_KEY", "TWILIO_ACCOUNT_SID", "TWILIO_AUTH_TOKEN", "RETELL_API_KEY", "CONVEX_DEPLOY_KEY", "CALENDAR_BOOKING_URL"]) {
    const input = document.getElementById(key) || (key === "CALENDAR_BOOKING_URL" ? document.getElementById("bookingUrl") : null);
    if (input && configured[key]) input.placeholder = "Configured - leave blank to keep";
  }
  renderIntegrationStatus(configured, values);
  const missing = Object.entries(settings.status)
    .filter(([, value]) => !value.ready)
    .map(([key, value]) => `${key}: ${value.missing.join(", ")}`);
  $("#settingsNote").textContent = missing.length
    ? `Missing setup - ${missing.join(" | ")}`
    : "All live channels are connected. Launching a campaign will contact real leads.";
}

function renderCampaign(campaign, activities = []) {
  if (!campaign) return;
  state.lastCampaign = campaign;
  state.lastPlanSignature = briefSignature();
  state.planSteps = (campaign.steps || []).map((step) => {
    const cleanEmail = step.channel === "email" ? splitEmailSubject(step.body, step.subject || "") : { subject: "", body: step.body || "" };
    return {
      channel: step.channel,
      title: step.title,
      when: step.when,
      delayMinutes: Number.isFinite(Number(step.delayMinutes)) ? Number(step.delayMinutes) : 0,
      subject: step.channel === "email" ? cleanEmail.subject : "",
      body: cleanEmail.body,
      html: step.html || (step.channel === "email" ? channelHtml("email", cleanEmail.body) : ""),
      variants: Array.isArray(step.variants) ? step.variants : []
    };
  });
  state.branches = {
    interested: ((campaign.branches && campaign.branches.interested) || []).map(normalizeUiStep),
    declined: ((campaign.branches && campaign.branches.declined) || []).map(normalizeUiStep)
  };
  $("#campaignName").textContent = campaign.name;
  $("#campaignSummary").textContent = `${campaign.summary}${campaign.generatedBy ? ` Generated by ${campaign.generatedBy}.` : ""}`;
  renderTouchMap();
  renderBranchEditors();
  renderCampaignControls();

  if (activities.length) {
    // Prepend newest events to the top even when paginating.
    $("#activityFeed").innerHTML = activities.map(activityMarkup).join("") + $("#activityFeed").innerHTML;
    $("#activityPagingNote").textContent = `Showing ${$("#activityFeed").children.length}+`;
  }
}

function renderTouchMap() {
  if (!state.planSteps.length) {
    $("#touchMap").innerHTML = `
      <div class="empty-state">
        <strong>No touch map yet</strong>
        <span>Generate a plan to review the call, SMS, and email sequence before launch.</span>
      </div>
    `;
    return;
  }
  if (!state.planEditMode) {
    $("#touchMap").innerHTML = state.planSteps.map((step, index) => `
      <article class="touch touch-${escapeHtml(step.channel)} ${state.invalidStepIndex === index ? "needs-body" : ""}" data-step-index="${index}">
        ${badge(step.channel)}
        <div class="touch-body">
          <div class="touch-head">
            <h3>${escapeHtml(step.title)}</h3>
            <span>${Number(step.delayMinutes || 0) === 0 ? "Immediate" : `+${escapeHtml(step.delayMinutes)}m`}</span>
          </div>
          <p class="touch-time">${escapeHtml(step.when)}</p>
          ${step.channel === "email" && step.subject ? `<p class="touch-subject"><strong>Subject:</strong> ${escapeHtml(step.subject)}</p>` : ""}
          ${Array.isArray(step.variants) && step.variants.length ? `<p><span class="chip chip-indigo">A/B testing - ${escapeHtml(step.variants.length)} variants</span></p>` : ""}
          <p class="touch-copy">${lineBreaks(step.body)}</p>
          <div class="touch-tools">
            <button class="secondary mini" type="button" data-action="ai">Generate with AI</button>
          </div>
        </div>
      </article>
    `).join("");
    bindTouchMap();
    return;
  }

  const campaign = state.lastCampaign || { name: "Custom drip", goal: "", tone: "", summary: "" };
  const meta = `
    <article class="touch touch-meta is-editing" data-campaign-meta="true">
      <span class="badge crm">plan</span>
      <div class="touch-body">
        <div class="touch-head">
          <h3>Campaign metadata</h3>
          <span>Edit mode</span>
        </div>
        <div class="field-grid">
          <label>
            Campaign name
            <input data-campaign-field="name" value="${escapeHtml(campaign.name || "")}">
          </label>
          <label>
            Goal
            <input data-campaign-field="goal" value="${escapeHtml(campaign.goal || "")}">
          </label>
        </div>
        <div class="field-grid">
          <label>
            Tone
            <input data-campaign-field="tone" value="${escapeHtml(campaign.tone || "")}">
          </label>
          <label>
            Summary
            <input data-campaign-field="summary" value="${escapeHtml(campaign.summary || "")}">
          </label>
        </div>
      </div>
    </article>
  `;

  $("#touchMap").innerHTML = meta + state.planSteps.map((step, index) => {
    const isEmail = step.channel === "email";
    const delayValue = Number.isFinite(Number(step.delayMinutes)) ? Number(step.delayMinutes) : 0;
    return `
    <article class="touch touch-${escapeHtml(step.channel)} is-editing ${state.invalidStepIndex === index ? "needs-body" : ""}" data-step-index="${index}">
      ${badge(step.channel)}
      <div class="touch-body">
        <div class="touch-head">
          <h3>${escapeHtml(step.title || `Touch ${index + 1}`)}</h3>
          <span>${delayValue === 0 ? "Immediate" : `+${escapeHtml(delayValue)}m`}</span>
        </div>
        <div class="field-grid">
          <label>
            Channel
            <select data-field="channel">
              <option value="call" ${step.channel === "call" ? "selected" : ""}>call</option>
              <option value="sms" ${step.channel === "sms" ? "selected" : ""}>sms</option>
              <option value="email" ${step.channel === "email" ? "selected" : ""}>email</option>
            </select>
          </label>
          <label>
            Delay (minutes)
            <input data-field="delayMinutes" type="number" min="0" value="${escapeHtml(delayValue)}">
          </label>
        </div>
        <label>
          Title
          <input data-field="title" value="${escapeHtml(step.title)}">
        </label>
        <label>
          Timing label
          <input data-field="when" value="${escapeHtml(step.when)}">
        </label>
        ${isEmail ? `
          <label>
            Subject
            <input data-field="subject" value="${escapeHtml(step.subject)}">
          </label>
        ` : ""}
        <label>
          Content
          <textarea data-field="body" rows="5">${escapeHtml(step.body)}</textarea>
        </label>
        <div class="variant-list">
          ${(step.variants || []).map((variant, variantIndex) => `
            <div class="variant-card" data-variant-index="${variantIndex}">
              <strong>Variant ${variantIndex + 1}</strong>
              ${isEmail ? `<input data-variant-field="subject" placeholder="Variant subject" value="${escapeHtml(variant.subject || "")}">` : ""}
              <textarea data-variant-field="body" rows="4" placeholder="Variant body">${escapeHtml(variant.body || "")}</textarea>
              ${isEmail ? `<textarea data-variant-field="html" rows="4" placeholder="Variant HTML">${escapeHtml(variant.html || "")}</textarea>` : ""}
              <button class="secondary mini danger-soft" type="button" data-action="removeVariant" data-variant="${variantIndex}">Remove variant</button>
            </div>
          `).join("")}
        </div>
        ${isEmail ? `
          <label>
            Email HTML
            <textarea data-field="html" rows="6">${escapeHtml(step.html)}</textarea>
          </label>
        ` : ""}
        <div class="touch-tools">
          <button class="secondary mini" type="button" data-action="up">Up</button>
          <button class="secondary mini" type="button" data-action="down">Down</button>
          <button class="secondary mini" type="button" data-action="duplicate">Duplicate</button>
          <button class="secondary mini" type="button" data-action="addVariant">Add variant</button>
          <button class="secondary mini danger-soft" type="button" data-action="remove">Remove</button>
          <button class="secondary mini" type="button" data-action="ai">Generate with AI</button>
        </div>
      </div>
    </article>
    `;
  }).join("");
  bindTouchMap();
}

function bindTouchMap() {
  document.querySelectorAll("[data-campaign-meta=\"true\"] [data-campaign-field]").forEach((input) => {
    const field = input.dataset.campaignField;
    input.addEventListener("input", () => {
      if (!state.lastCampaign) state.lastCampaign = { name: "", goal: "", tone: "", summary: "" };
      state.lastCampaign[field] = input.value;
      if (field === "name") $("#campaignName").textContent = input.value || "Custom drip";
      if (field === "summary") {
        const summary = input.value || "";
        $("#campaignSummary").textContent = `${summary}${state.lastCampaign.generatedBy ? ` Generated by ${state.lastCampaign.generatedBy}.` : ""}`;
      }
    });
  });

  document.querySelectorAll("[data-step-index]").forEach((node) => {
    const index = Number(node.dataset.stepIndex);
    node.querySelectorAll("[data-field]").forEach((input) => {
      const field = input.dataset.field;
      if (input.tagName === "SELECT") {
        input.addEventListener("change", () => {
          const nextChannel = input.value;
          const step = state.planSteps[index];
          const previousChannel = step.channel;
          if (nextChannel === previousChannel) return;

          saveChannelDraft(step, previousChannel);
          const previousTitle = step.title;
          step[field] = nextChannel;
          applyChannelDraft(step, nextChannel, index, previousTitle);

          renderTouchMap();
        });
        return;
      }
      input.addEventListener("input", () => {
        const value = input.value;
        state.planSteps[index][field] = field === "delayMinutes" ? Number(value || 0) : value;
      });
    });
    node.querySelectorAll("[data-variant-index]").forEach((variantNode) => {
      const variantIndex = Number(variantNode.dataset.variantIndex);
      variantNode.querySelectorAll("[data-variant-field]").forEach((input) => {
        input.addEventListener("input", () => {
          if (!state.planSteps[index].variants) state.planSteps[index].variants = [];
          if (!state.planSteps[index].variants[variantIndex]) state.planSteps[index].variants[variantIndex] = {};
          state.planSteps[index].variants[variantIndex][input.dataset.variantField] = input.value;
        });
      });
    });
    node.querySelectorAll("[data-action]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const action = btn.dataset.action;
        if (action === "up" && index > 0) {
          const temp = state.planSteps[index - 1];
          state.planSteps[index - 1] = state.planSteps[index];
          state.planSteps[index] = temp;
          renderTouchMap();
          return;
        }
        if (action === "down" && index < state.planSteps.length - 1) {
          const temp = state.planSteps[index + 1];
          state.planSteps[index + 1] = state.planSteps[index];
          state.planSteps[index] = temp;
          renderTouchMap();
          return;
        }
        if (action === "duplicate") {
          state.planSteps.splice(index + 1, 0, { ...state.planSteps[index] });
          renderTouchMap();
          return;
        }
        if (action === "addVariant") {
          if (!state.planSteps[index].variants) state.planSteps[index].variants = [];
          state.planSteps[index].variants.push({ subject: state.planSteps[index].subject || "", body: state.planSteps[index].body || "", html: state.planSteps[index].html || "" });
          renderTouchMap();
          return;
        }
        if (action === "removeVariant") {
          state.planSteps[index].variants.splice(Number(btn.dataset.variant), 1);
          renderTouchMap();
          return;
        }
        if (action === "remove") {
          state.planSteps.splice(index, 1);
          renderTouchMap();
          return;
        }
        if (action === "ai") {
          await aiGenerateStep(index, btn);
        }
      });
    });
  });
}

function branchStepTemplate(branchName, step, index) {
  const isEmail = step.channel === "email";
  return `
    <article class="branch-step" data-branch="${escapeHtml(branchName)}" data-branch-index="${index}">
      <div class="field-grid">
        <label>Channel
          <select data-branch-field="channel">
            <option value="call" ${step.channel === "call" ? "selected" : ""}>call</option>
            <option value="sms" ${step.channel === "sms" ? "selected" : ""}>sms</option>
            <option value="email" ${step.channel === "email" ? "selected" : ""}>email</option>
          </select>
        </label>
        <label>Delay (minutes)<input data-branch-field="delayMinutes" type="number" min="0" value="${escapeHtml(step.delayMinutes || 0)}"></label>
      </div>
      <label>Title<input data-branch-field="title" value="${escapeHtml(step.title || "")}"></label>
      <label>Timing label<input data-branch-field="when" value="${escapeHtml(step.when || "")}"></label>
      ${isEmail ? `<label>Subject<input data-branch-field="subject" value="${escapeHtml(step.subject || "")}"></label>` : ""}
      <label>Content<textarea data-branch-field="body" rows="4">${escapeHtml(step.body || "")}</textarea></label>
      <p class="setup-note">Use <code>{{booking.url}}</code> to insert the booking link.</p>
      <button class="secondary mini danger-soft" type="button" data-branch-remove>Remove branch touch</button>
    </article>
  `;
}

function renderBranchEditors() {
  for (const [branchName, rootId] of [["interested", "branchInterested"], ["declined", "branchDeclined"]]) {
    const root = document.getElementById(rootId);
    if (!root) continue;
    const steps = state.branches[branchName] || [];
    root.innerHTML = steps.length
      ? steps.map((step, index) => branchStepTemplate(branchName, step, index)).join("")
      : `<div class="empty-state compact-empty"><span>No ${escapeHtml(branchName)} branch touches yet.</span></div>`;
  }
  document.querySelectorAll("[data-branch-index]").forEach((node) => {
    const branchName = node.dataset.branch;
    const index = Number(node.dataset.branchIndex);
    node.querySelectorAll("[data-branch-field]").forEach((input) => {
      input.addEventListener("input", () => {
        const field = input.dataset.branchField;
        state.branches[branchName][index][field] = field === "delayMinutes" ? Number(input.value || 0) : input.value;
      });
      if (input.tagName === "SELECT") {
        input.addEventListener("change", () => {
          state.branches[branchName][index].channel = input.value;
          renderBranchEditors();
        });
      }
    });
    const remove = node.querySelector("[data-branch-remove]");
    if (remove) remove.addEventListener("click", () => {
      state.branches[branchName].splice(index, 1);
      renderBranchEditors();
    });
  });
}

function addBranchStep(branchName) {
  state.branches[branchName].push(normalizeUiStep({
    channel: branchName === "interested" ? "email" : "sms",
    title: branchName === "interested" ? "Book the next step" : "Respectful close-out",
    when: `Branch ${branchName} +15m`,
    delayMinutes: 15,
    body: branchName === "interested"
      ? "Thanks {{lead.name}} - glad this is interesting. Grab a time here and I will make sure the next step is useful: {{booking.url}}"
      : "Thanks for letting me know, {{lead.name}}. I will close the loop for now. Reply anytime if the timing changes."
  }));
  renderBranchEditors();
}

function defaultBranchPath(branchName) {
  if (branchName === "interested") {
    return [
      {
        channel: "email",
        title: "Send booking link",
        when: "Interested reply +15m",
        delayMinutes: 15,
        subject: "Best next step",
        body: "Thanks {{lead.name}} - glad this is interesting. Grab a time here and I will make sure the next step is useful: {{booking.url}}",
        html: ""
      },
      {
        channel: "sms",
        title: "Booking nudge",
        when: "Interested reply +2h",
        delayMinutes: 120,
        body: "Hi {{lead.name}}, sending this again so it is easy: {{booking.url}}. Happy to help if you want the short version first. Reply STOP to opt out."
      },
      {
        channel: "call",
        title: "Hot lead follow-up call",
        when: "Interested reply +1 business day",
        delayMinutes: 1440,
        body: "Call {{lead.name}} from {{lead.company}}. Thank them for the interest, reference {{booking.url}}, answer one question, and book the next step."
      }
    ];
  }
  return [
    {
      channel: "sms",
      title: "Respectful close-out",
      when: "Declined reply +15m",
      delayMinutes: 15,
      body: "Thanks for letting me know, {{lead.name}}. I will close the loop for now. Reply anytime if the timing changes. Reply STOP to opt out."
    },
    {
      channel: "email",
      title: "Close the loop",
      when: "Declined reply +1 day",
      delayMinutes: 1440,
      subject: "Closing the loop",
      body: "Hi {{lead.name}},\n\nThanks for the quick reply. I will close the loop for now so we are not adding noise to your inbox.\n\nIf this becomes relevant later for {{lead.company}}, reply here and I will pick it back up.\n\nUnsubscribe: reply STOP and I will close the loop.",
      html: ""
    }
  ].map((step) => step.channel === "email" ? { ...step, html: channelHtml("email", step.body) } : step);
}

function branchIntentInstruction(branchName, step, index, custom = "") {
  const direction = branchName === "interested"
    ? "The lead replied positively or asked for more. Create a further automation path that moves them toward a booked conversation without sounding pushy."
    : "The lead declined or showed low intent. Create a respectful close-out/recycle path that preserves trust and leaves the door open.";
  const customLine = custom ? `Operator direction: ${custom}` : "";
  return [
    direction,
    customLine,
    `Branch: ${branchName}. Touch ${index + 1}: ${step.title}. Timing: ${step.when}.`,
    "Use {{lead.name}}, {{lead.company}}, and {{booking.url}} when useful.",
    "Keep it specific to the campaign direction, audience, and offer. Include a clear CTA. SMS must include Reply STOP to opt out. Email must include subject, body, and html."
  ].filter(Boolean).join("\n");
}

async function aiFillBranchStep(branchName, index, custom = "") {
  const step = state.branches[branchName][index];
  if (!step) return false;
  const brief = currentBrief();
  const result = await api("/api/campaigns/step-generate", {
    method: "POST",
    body: JSON.stringify({
      channel: step.channel,
      instruction: branchIntentInstruction(branchName, step, index, custom),
      description: brief.description,
      audience: brief.audience,
      offer: brief.offer
    })
  });
  step.title = result.step.title || step.title;
  step.body = result.step.body || step.body;
  if (step.channel === "email") {
    const cleanEmail = splitEmailSubject(step.body, result.step.subject || step.subject);
    step.subject = cleanEmail.subject || result.step.subject || step.subject;
    step.body = cleanEmail.body || step.body;
    step.html = result.step.html || step.html || channelHtml("email", step.body);
  }
  return Boolean(String(step.body || "").trim());
}

async function generateBranchPath(branchName, button = null, { prompt = true } = {}) {
  const custom = prompt
    ? await promptInput(`Describe what the ${branchName} reply path should do.`, {
      title: `Generate ${branchName} path`,
      defaultValue: branchName === "interested"
        ? "Book the qualified lead quickly, send the booking link, then follow up by SMS/call if they do not book."
        : "Acknowledge the decline, stop pressure, and create one light future-friendly follow-up.",
      placeholder: "Example: book the meeting, send proof, then call tomorrow"
    })
    : "";
  if (custom === false) return false;
  const original = button ? button.textContent : "";
  if (button) {
    button.disabled = true;
    button.textContent = "Generating";
  }
  try {
    state.branches[branchName] = defaultBranchPath(branchName).map(normalizeUiStep);
    const aiReady = state.latestSettings && state.latestSettings.status && state.latestSettings.status.ai && state.latestSettings.status.ai.ready;
    if (aiReady) {
      for (let i = 0; i < state.branches[branchName].length; i += 1) {
        if (button) button.textContent = `Writing ${i + 1}/${state.branches[branchName].length}`;
        try {
          await aiFillBranchStep(branchName, i, custom || "");
        } catch (error) {
          state.lastAutoFillUsedFallback = true;
          console.error(`Branch AI fill failed for ${branchName} ${i + 1}`, error);
        }
      }
    } else {
      state.lastAutoFillUsedFallback = true;
    }
    renderBranchEditors();
    toast(`${titleCase(branchName)} branch path generated.`, "success");
    return true;
  } finally {
    if (button) {
      button.disabled = false;
      button.textContent = original;
    }
  }
}

async function generateAllBranchPaths(button = null, options = {}) {
  const original = button ? button.textContent : "";
  if (button) {
    button.disabled = true;
    button.textContent = "Generating paths";
  }
  try {
    await generateBranchPath("interested", null, { prompt: false, ...options });
    await generateBranchPath("declined", null, { prompt: false, ...options });
    return true;
  } finally {
    if (button) {
      button.disabled = false;
      button.textContent = original;
    }
  }
}

async function aiGenerateStep(index, button, instructionOverride = "") {
  const step = state.planSteps[index];
  const instruction = instructionOverride
    ? String(instructionOverride)
    : await promptInput("Give one sentence for what this node should say/do. For email, it will generate subject + HTML too.", { title: "Describe this touch", defaultValue: step.title || "" });
  if (!instruction) return;
  const original = button.textContent;
  button.disabled = true;
  button.textContent = "Generating";
  try {
    const brief = currentBrief();
    const result = await api("/api/campaigns/step-generate", {
      method: "POST",
      body: JSON.stringify({
        channel: step.channel,
        instruction,
        description: brief.description,
        audience: brief.audience,
        offer: brief.offer
      })
    });
    // Preserve the plan structure (timing/channel); only rewrite the content.
    step.title = result.step.title || step.title;
    step.body = result.step.body || step.body;
    if (step.channel === "email") {
      const cleanEmail = splitEmailSubject(step.body, result.step.subject || step.subject);
      step.subject = cleanEmail.subject || result.step.subject || step.subject;
      step.body = cleanEmail.body || step.body;
      step.html = result.step.html || step.html || channelHtml("email", step.body);
    }
    renderTouchMap();
  } catch (error) {
    notify(error.message, { type: "error" });
  } finally {
    button.disabled = false;
    button.textContent = original;
  }
}

async function aiFillStepNoPrompt(index, instruction) {
  const step = state.planSteps[index];
  if (!step) return false;
  const brief = currentBrief();
  const result = await api("/api/campaigns/step-generate", {
    method: "POST",
    body: JSON.stringify({
      channel: step.channel,
      instruction,
      description: brief.description,
      audience: brief.audience,
      offer: brief.offer
    })
  });
  step.title = result.step.title || step.title;
  step.body = result.step.body || step.body;
  if (step.channel === "email") {
    const cleanEmail = splitEmailSubject(step.body, result.step.subject || step.subject);
    step.subject = cleanEmail.subject || result.step.subject || step.subject;
    step.body = cleanEmail.body || step.body;
    step.html = result.step.html || step.html || channelHtml("email", step.body);
  }
  return Boolean(String(step.body || "").trim());
}

function applyFallbackStepCopy(step, index, previous = {}) {
  step.title = step.title || previous.title || channelTitle(step.channel, index, previous.title || "");
  if (step.channel === "email") {
    const fallback = campaignEmailFallback(step, index);
    step.subject = step.subject || fallback.subject;
    step.body = fallback.body;
    step.html = fallback.html;
    return;
  }
  step.body = channelBody(step.channel);
}

function missingBodySteps() {
  return (state.planSteps || [])
    .map((step, index) => ({ step, index }))
    .filter(({ step }) => !String(step.body || "").trim());
}

function focusTouchStep(index) {
  state.invalidStepIndex = index;
  state.planEditMode = true;
  $("#togglePlanEdit").textContent = "Done editing";
  renderTouchMap();
  const node = document.querySelector(`[data-step-index="${index}"]`);
  if (node) node.scrollIntoView({ behavior: "smooth", block: "center" });
}

async function ensureTouchMapReadyForLaunch(button) {
  const missing = missingBodySteps();
  if (!missing.length) {
    state.invalidStepIndex = -1;
    return true;
  }

  const first = missing[0];
  focusTouchStep(first.index);
  const label = `Touch #${first.index + 1}`;
  const confirmed = await confirmAction(`${label} is missing its message/script body. Generate missing copy now so this campaign can launch?`, {
    title: "Touch map needs copy",
    confirmLabel: "Generate copy"
  });
  if (!confirmed) {
    notify(`${label} needs copy before launch. Fill the Content field or use Generate with AI.`, { type: "error" });
    return false;
  }

  const original = button ? button.innerHTML : "";
  if (button) {
    button.disabled = true;
    button.innerHTML = "<span>Writing missing copy...</span><small>Preparing touch map</small>";
  }
  try {
    for (const { step, index } of missing) {
      const instruction = step.title
        ? `Write this ${step.channel.toUpperCase()} touch for launch: ${step.title}. Timing: ${step.when}. Include a clear CTA and use the campaign audience/offer.`
        : `Write a strong ${step.channel.toUpperCase()} touch for launch. Timing: ${step.when}. Include a clear CTA and use the campaign audience/offer.`;
      const filled = await aiFillStepNoPrompt(index, instruction);
      if (!filled) applyFallbackStepCopy(step, index);
    }
    const stillMissing = missingBodySteps();
    if (stillMissing.length) {
      focusTouchStep(stillMissing[0].index);
      notify(`Touch #${stillMissing[0].index + 1} still needs copy before launch.`, { type: "error" });
      return false;
    }
    state.invalidStepIndex = -1;
    renderTouchMap();
    return true;
  } catch (error) {
    focusTouchStep(first.index);
    notify(`I couldn't generate the missing copy: ${error.message}. Fill the highlighted Content field or check the AI key.`, { type: "error" });
    return false;
  } finally {
    if (button) {
      button.disabled = false;
      button.innerHTML = original;
    }
  }
}

async function autoFillTouchMapFromPlan(sourceStatus, button) {
  const aiReady = sourceStatus && sourceStatus.ai && sourceStatus.ai.ready;
  state.lastAutoFillUsedFallback = false;
  if (!state.planSteps.length) return true;
  if (!aiReady) {
    toast("Plan generated with template copy. Add an Anthropic key to AI-fill every node.", "info");
    return true;
  }

  const maxSteps = Math.min(18, state.planSteps.length);
  const original = button ? button.innerHTML : "";
  if (button) {
    button.disabled = true;
    button.classList.add("is-loading");
    button.setAttribute("aria-busy", "true");
  }
  let ok = true;
  try {
    toast("Writing touch map copy...", "info");
    for (let i = 0; i < maxSteps; i += 1) {
      const step = state.planSteps[i];
      const previous = {
        title: step.title || "",
        body: step.body || "",
        subject: step.subject || "",
        html: step.html || ""
      };
      const channel = step.channel.toUpperCase();
      const instruction = step.title
        ? `Write this ${channel} touch for the campaign: ${step.title}. Timing: ${step.when}. Must reference the campaign direction/offer and include a clear CTA. For EMAIL: include subject + complete email-safe HTML with inline styles.`
        : `Write a strong ${channel} touch for the campaign. Timing: ${step.when}. Must reference the campaign direction/offer and include a clear CTA. For EMAIL: include subject + complete email-safe HTML with inline styles.`;
      if (button) button.innerHTML = `<span class="btn-dots" aria-hidden="true"></span> Writing ${i + 1}/${maxSteps}`;
      // Clear existing placeholder copy so we never "fall back" to generic template content.
      step.body = "";
      if (step.channel === "email") {
        step.subject = "";
        step.html = "";
      }
      try {
        const filled = await aiFillStepNoPrompt(i, instruction);
        if (!filled) {
          applyFallbackStepCopy(step, i, previous);
          ok = false;
          state.lastAutoFillUsedFallback = true;
        }
      } catch (error) {
        applyFallbackStepCopy(step, i, previous);
        ok = false;
        state.lastAutoFillUsedFallback = true;
        console.error(`Auto-fill failed for touch ${i + 1}`, error);
      }
      if ((i + 1) % 2 === 0 || i === maxSteps - 1) renderTouchMap();
    }
    if (!ok) return true;
    toast("Touch map filled. Review and launch.", "success");
  } catch (error) {
    ok = false;
    toast(`Auto-fill failed: ${error && error.message ? error.message : "Unknown error"}. You can still use AI fill per-node.`, "error");
    console.error("Auto-fill failed", error);
  } finally {
    if (button) {
      button.disabled = false;
      button.classList.remove("is-loading");
      button.removeAttribute("aria-busy");
      button.innerHTML = original;
    }
  }
  return ok;
}

function crmLeadById(leadId) {
  if (!leadId) return null;
  return (state.crmDb.leads || []).find((lead) => lead.id === leadId) || null;
}

function crmCampaignById(campaignId) {
  if (!campaignId) return null;
  return (state.crmDb.campaigns || []).find((campaign) => campaign.id === campaignId) || null;
}

function activityTargetLine(activity) {
  const lead = crmLeadById(activity.leadId);
  const campaign = crmCampaignById(activity.campaignId);
  const channel = String(activity.channel || "").toLowerCase();
  const phone = activity.to || activity.phone || lead?.phone || "";
  const email = activity.email || lead?.email || "";
  const target = channel === "email"
    ? email || phone
    : channel === "sms" || channel === "call"
      ? phone || email
      : phone || email;
  const parts = [];
  if (lead?.name) parts.push(`Lead: ${lead.name}`);
  if (target) parts.push(`To: ${target}`);
  if (campaign?.name || activity.campaignName) parts.push(`Campaign: ${campaign?.name || activity.campaignName}`);
  return parts.join(" | ");
}

function activityMarkup(activity) {
  const fullText = String(activity.detail || activity.body || "");
  const excerpt = fullText.slice(0, 220);
  const provider = String(activity.provider || "crm");
  const isLog = provider === "extractor" || provider === "ai_responder_log" || provider === "callback_log";
  const isCallback = provider === "callback";
  const label = provider === "extractor"
    ? "Enrichment"
    : provider === "ai_responder_log"
      ? "AI responder"
      : provider === "callback_log"
        ? "Callback log"
        : provider === "callback"
          ? `Callback scheduled - ${relativeDate(activity.dueAt || activity.createdAt)}`
          : channelLabel(activity.channel);
  const targetLine = activityTargetLine(activity);
  return `
    <article class="activity activity-${escapeHtml(activity.channel || "crm")} ${isLog ? "activity-log" : ""} ${isCallback ? "activity-callback" : ""}" data-activity-id="${escapeHtml(activity.id)}" tabindex="0" title="Edit touch">
      ${isLog || isCallback ? `<span class="badge crm">${escapeHtml(label)}</span>` : badge(activity.channel)}
      <div>
        <h3>${escapeHtml(activity.title || "Activity")}</h3>
        ${targetLine ? `<p class="activity-target">${escapeHtml(targetLine)}</p>` : ""}
        <p>${lineBreaks(excerpt)}${fullText.length > 220 ? "..." : ""}</p>
        <p class="activity-meta">${escapeHtml(provider)}${activity.dueAt ? ` - due ${escapeHtml(compactDate(activity.dueAt))}` : ""}</p>
      </div>
      <span class="activity-status">${escapeHtml(activity.status)}</span>
    </article>
  `;
}

async function loadActivityPage(reset = false, options = {}) {
  const limit = 40;
  if (reset) {
    state.activityCursor = 0;
    state.activityNextCursor = 0;
    $("#activityFeed").innerHTML = "";
  }
  const cursor = reset ? 0 : (state.activityNextCursor || 0);
  const result = await api(`/api/activities?limit=${limit}&cursor=${cursor}`, {
    skipAuthPrompt: Boolean(options.skipAuthPrompt)
  });
  const items = Array.isArray(result.items) ? result.items : [];
  if (items.length) {
    const html = items.map(activityMarkup).join("");
    $("#activityFeed").innerHTML = $("#activityFeed").innerHTML + html;
  }
  state.activityNextCursor = result.nextCursor === null ? 0 : Number(result.nextCursor || 0);
  const shown = $("#activityFeed").children.length;
  const total = Number(result.total || shown);
  $("#activityPagingNote").textContent = total ? `Showing ${shown} of ${total}` : "";
  $("#loadMoreActivity").disabled = result.nextCursor === null || !items.length;
  $("#loadMoreActivity").textContent = result.nextCursor === null ? "End of feed" : "Load more";
}

function leadBadges(lead) {
  const badges = [];
  if (lead.optedOut) badges.push(`<span class="badge badge-optout" title="Opted out">DNC</span>`);
  if (lead.replySentiment === "interested") badges.push(`<span class="badge badge-hot" title="Replied YES">HOT</span>`);
  if (lead.replySentiment === "declined") badges.push(`<span class="badge badge-cold" title="Replied NO">DECLINED</span>`);
  if (lead.replyChannel) badges.push(`<span class="badge badge-reply">replied via ${escapeHtml(lead.replyChannel)}</span>`);
  return badges.length ? `<div class="metric-row">${badges.join("")}</div>` : "";
}

function renderKpiStrip(a) {
  const card = $("#analyticsCard");
  if (!card) return;
  const t = a.totals || {};
  card.innerHTML = `
    <article class="kpi-card"><span>Total leads</span><strong>${escapeHtml(t.leads || 0)}</strong></article>
    <article class="kpi-card"><span>Reply rate</span><strong>${escapeHtml(percent(t.replyRate))}</strong></article>
    <article class="kpi-card"><span>Hot leads</span><strong>${escapeHtml(t.hotLeads || 0)}</strong></article>
    <article class="kpi-card"><span>Opt-out rate</span><strong>${escapeHtml(percent(t.optOutRate))}</strong></article>
  `;
}

function renderAnalyticsDashboard(a) {
  state.analytics = a;
  renderKpiStrip(a);
  const breakdown = $("#channelBreakdown");
  if (!breakdown) return;
  const rows = ["email", "sms", "call"].map((ch) => {
    const b = (a.byChannel && a.byChannel[ch]) || {};
    return `
      <tr>
        <td><span class="chip ${ch}">${escapeHtml(channelLabel(ch))}</span></td>
        <td>${escapeHtml(b.delivered || 0)}</td>
        <td>${escapeHtml(b.replied || 0)}</td>
        <td>${escapeHtml(b.failed || 0)}</td>
        <td>${escapeHtml(percent(b.replyRate || 0))}</td>
      </tr>
    `;
  }).join("");
  breakdown.innerHTML = `
    <table class="data-table channel-table">
      <thead><tr><th>Channel</th><th>Delivered</th><th>Replies</th><th>Failed</th><th>Reply rate</th></tr></thead>
      <tbody>${rows}</tbody>
    </table>
  `;
}

function renderCampaignControls() {
  const root = $("#campaignControlsPanel");
  const builderRoot = $("#builderCampaignControls");
  const campaigns = (state.crmDb.campaigns || []).slice(0, 8);
  const campaignCard = (campaign) => {
    const status = String(campaign.status || "draft");
    const autoPaused = status === "paused" && campaign.pauseReason === "auto";
    const actionButton = status === "paused"
      ? `<button class="secondary mini success-soft" type="button" data-campaign-action="resume" data-campaign-id="${escapeHtml(campaign.id)}">Resume campaign</button>`
      : status === "running"
        ? `<button class="secondary mini danger-soft" type="button" data-campaign-action="pause" data-campaign-id="${escapeHtml(campaign.id)}">Pause campaign</button>`
        : `<span class="chip">${escapeHtml(titleCase(status))}</span>`;
    return `
    <article class="campaign-control-card">
      <div>
        <strong>${escapeHtml(campaign.name || "Campaign")}</strong>
        <p>${escapeHtml(status)}${campaign.retellAgentId ? ` / agent ${escapeHtml(campaign.retellAgentId)}` : ""}</p>
        ${autoPaused ? `<div class="metric-row"><span class="chip chip-amber">Auto-paused</span>${Array.isArray(campaign.pauseAlarms) && campaign.pauseAlarms.length ? `<span class="chip">${escapeHtml(campaign.pauseAlarms[0])}</span>` : ""}</div>` : ""}
      </div>
      <div class="toolbar">
        ${actionButton}
        <button class="secondary mini" type="button" data-campaign-action="agent" data-campaign-id="${escapeHtml(campaign.id)}">Change agent</button>
        <button class="secondary mini" type="button" data-campaign-action="template" data-campaign-id="${escapeHtml(campaign.id)}">Save template</button>
      </div>
    </article>
  `;
  };
  const html = campaigns.length
    ? campaigns.map(campaignCard).join("")
    : `<div class="empty-state compact-empty"><span>No campaigns yet.</span></div>`;
  if (root) {
    root.innerHTML = html;
    bindCampaignControlButtons(root);
  }
  if (builderRoot) {
    builderRoot.innerHTML = campaigns[0] ? campaignCard(campaigns[0]) : "";
    bindCampaignControlButtons(builderRoot);
    renderAgentResolution(campaigns[0] && campaigns[0].id);
  }
}

function bindCampaignControlButtons(root = document) {
  root.querySelectorAll("[data-campaign-action]").forEach((button) => {
    button.addEventListener("click", async () => {
      const campaignId = button.dataset.campaignId;
      const action = button.dataset.campaignAction;
      if (action === "pause" || action === "resume") {
        const confirmed = await confirmAction(`${titleCase(action)} this campaign?`, { title: `${titleCase(action)} campaign`, confirmLabel: titleCase(action), danger: action === "pause" });
        if (!confirmed) return;
        await api(`/api/campaigns/${encodeURIComponent(campaignId)}/${action}`, { method: "POST" });
        await refreshCrm({ skipAuthPrompt: true });
        toast(`Campaign ${action}d.`, "success");
        return;
      }
      if (action === "agent") {
        const agents = await api("/api/retell-agents", { skipAuthPrompt: true });
        const current = (state.crmDb.campaigns || []).find((campaign) => campaign.id === campaignId)?.retellAgentId || "";
        const retellAgentId = await chooseRetellAgent(agents.agents || [], current);
        if (retellAgentId === false) return;
        await api(`/api/campaigns/${encodeURIComponent(campaignId)}/agent`, { method: "PATCH", body: JSON.stringify({ retellAgentId }) });
        await refreshCrm({ skipAuthPrompt: true });
        toast("Campaign agent updated.", "success");
        return;
      }
      if (action === "template") {
        const name = await promptInput("Template name", { title: "Save campaign as template", placeholder: "Winning sequence" });
        if (name === false || !String(name).trim()) return;
        await api("/api/campaign-templates", {
          method: "POST",
          body: JSON.stringify({ fromCampaignId: campaignId, name: String(name).trim() }),
          skipAuthPrompt: true
        });
        await loadCampaignTemplates();
        toast("Campaign template saved.", "success");
      }
    });
  });
}

async function renderAgentResolution(campaignId) {
  const root = $("#agentResolutionPanel");
  if (!root) return;
  if (!campaignId) {
    root.innerHTML = "";
    return;
  }
  root.innerHTML = `<div class="recommendations-empty compact-empty">Checking agent routing...</div>`;
  try {
    const data = await api(`/api/calls/agent-resolution?campaignId=${encodeURIComponent(campaignId)}`, { skipAuthPrompt: true });
    const source = data.source || "";
    const sourceClass = source === "campaign" || source === "campaign-generated" ? "chip-green" : source === "env" ? "chip-amber" : "chip-red";
    root.innerHTML = `
      <article class="agent-resolution-card">
        <div class="panel-head compact-head">
          <h3>Agent resolution</h3>
          <span class="chip ${sourceClass}">${escapeHtml(source || "unknown")}</span>
        </div>
        <div class="fact-grid compact-facts">
          <div><span>Will use</span><strong>${escapeHtml(data.wouldUse || "phone-number default")}</strong></div>
          <div><span>Campaign</span><strong>${escapeHtml(data.campaignAgent || "none")}</strong></div>
          ${data.generatedAgent ? `<div><span>Generated caller</span><strong>${escapeHtml(data.generatedAgent)}</strong></div>` : ""}
          ${data.baseAgent ? `<div><span>Base agent</span><strong>${escapeHtml(data.baseAgent)}</strong></div>` : ""}
          <div><span>Env default</span><strong>${escapeHtml(data.envAgent || "none")}</strong></div>
        </div>
        <p>${escapeHtml(data.note || "")}</p>
      </article>
    `;
  } catch (error) {
    root.innerHTML = `<div class="recommendations-empty">Agent resolution unavailable: ${escapeHtml(error.message)}</div>`;
  }
}

async function loadAnalytics() {
  try {
    const data = await api("/api/analytics");
    renderAnalyticsDashboard(data);
  } catch { /* analytics is best-effort */ }
}

function filteredLeads(leads) {
  if (Array.isArray(state.leadSearchResults)) {
    return state.leadSearchResults.slice().sort((a, b) => state.leadSortDesc
      ? Number(b.score || 0) - Number(a.score || 0)
      : Number(a.score || 0) - Number(b.score || 0));
  }
  const query = state.leadSearch.trim().toLowerCase();
  return leads.filter((lead) => {
    const matchesText = !query || [lead.name, lead.email, lead.company, lead.phone]
      .some((value) => String(value || "").toLowerCase().includes(query));
    const matchesStage = !state.leadStageFilter || String(lead.stage || "New") === state.leadStageFilter;
    return matchesText && matchesStage;
  }).sort((a, b) => state.leadSortDesc
    ? Number(b.score || 0) - Number(a.score || 0)
    : Number(a.score || 0) - Number(b.score || 0));
}

function renderLeadStageOptions(leads) {
  const select = $("#leadStageFilter");
  if (!select) return;
  const stages = [...new Set(leads.map((lead) => lead.stage || "New"))].sort();
  const current = state.leadStageFilter;
  select.innerHTML = `<option value="">All stages</option>` + stages.map((stage) => (
    `<option value="${escapeHtml(stage)}">${escapeHtml(stage)}</option>`
  )).join("");
  select.value = current;
}

function renderLeadsTable(leads) {
  const root = $("#crmLeads");
  if (!root) return;
  renderLeadStageOptions(leads);
  const visibleLeads = filteredLeads(leads);
  const summary = $("#leadSearchSummary");
  if (summary) {
    summary.textContent = Array.isArray(state.leadSearchResults)
      ? `Showing ${visibleLeads.length} of ${state.leadSearchTotal} matching leads${state.activeSegmentId ? " from saved segment" : ""}.`
      : `Showing ${visibleLeads.length} CRM leads. Add filters to search the full lead intelligence index.`;
  }
  renderBulkToolbar();
  const rows = visibleLeads.map((lead) => `
    <tr data-lead-id="${escapeHtml(lead.id)}" tabindex="0">
      <td><input type="checkbox" data-lead-select="${escapeHtml(lead.id)}" ${state.selectedLeadIds.has(lead.id) ? "checked" : ""} aria-label="Select ${escapeHtml(lead.name || "lead")}"></td>
      <td><div class="lead-main"><strong>${escapeHtml(lead.name || "Unnamed lead")}</strong><span>${escapeHtml(lead.company || "No company")} / ${escapeHtml(lead.email || "No email")}</span></div></td>
      <td><span class="stage-pill">${escapeHtml(lead.stage || "New")}</span></td>
      <td>${aiChips(lead)}</td>
      <td>${lead.aiIntent ? `<span class="chip ${chipClass(lead.aiIntent)}" title="${escapeHtml(lead.aiReason || "")}">${escapeHtml(titleCase(lead.aiIntent))}</span>` : `<span class="chip">Unknown</span>`}</td>
      <td><span class="score-cell">${escapeHtml(lead.score || 0)}</span></td>
      <td>${escapeHtml(lead.nextAction || "No next action")}</td>
      <td>${Array.isArray(lead.tags) && lead.tags.length ? lead.tags.map((tag) => `<span class="chip">${escapeHtml(tag)}</span>`).join(" ") : leadBadges(lead) || `<span class="chip">No tags</span>`}</td>
      <td><button class="ai-score-button" type="button" data-ai-score-id="${escapeHtml(lead.id)}" title="Refresh AI score">Refresh</button></td>
    </tr>
  `).join("");
  root.innerHTML = rows ? `
    <table class="data-table leads-table">
      <thead>
        <tr>
          <th><input type="checkbox" data-select-all-leads aria-label="Select all visible leads"></th>
          <th>Lead</th><th>Stage</th><th>AI stage</th><th>AI intent</th>
          <th><button class="text-button" type="button" data-sort-score>Score ${state.leadSortDesc ? "down" : "up"}</button></th>
          <th>Next action</th><th>Tags</th><th>AI</th>
        </tr>
      </thead>
      <tbody>${rows}</tbody>
    </table>
  ` : `<div class="empty-state"><strong>No matching leads</strong><span>Adjust filters or load leads from the CRM.</span></div>`;
  bindLeadClicks();
}

function renderRecentActivity(activities) {
  const root = $("#recentActivity");
  if (!root) return;
  root.innerHTML = activities.length
    ? activities.slice(0, 8).map(activityMarkup).join("")
    : `<div class="empty-state"><strong>No activity yet</strong><span>Provider events, replies, and queued touches will appear here.</span></div>`;
  bindActivityClicks();
}

function kanbanGroupForLead(lead = {}) {
  if (lead.optedOut || /opted out|suppressed/i.test(lead.stage || "")) return "Opted out";
  if (/hot/i.test(lead.stage || "") || lead.aiStage === "hot" || lead.aiStage === "ready" || Number(lead.score || 0) >= 70) return "Hot";
  if (/engaged|qualified|won/i.test(lead.stage || "")) return "Engaged";
  if (/replied/i.test(lead.stage || "") || lead.replySentiment || lead.replyChannel) return "Replied";
  if (/sequence|call|called/i.test(lead.stage || "")) return "In sequence";
  return "Queued";
}

function kanbanUpdatePayload(lead, stage) {
  return {
    name: lead.name || "",
    company: lead.company || "",
    email: lead.email || "",
    phone: lead.phone || "",
    stage,
    score: Number(lead.score || 0),
    source: lead.source || "",
    owner: lead.owner || "",
    tags: Array.isArray(lead.tags) ? lead.tags : [],
    nextAction: lead.nextAction || "",
    notes: lead.notes || ""
  };
}

async function moveLeadToKanbanStage(leadId, stage) {
  const lead = (state.crmDb.leads || []).find((item) => item.id === leadId);
  if (!lead) return;
  const fromGroup = kanbanGroupForLead(lead);
  const targetGroup = KANBAN_GROUPS.find((group) => group.stage === stage)?.label || stage;
  if (fromGroup === targetGroup) return;
  if (lead.optedOut && stage !== "Opted out") {
    notify("This lead is opted out. Keep it suppressed unless you manually restore consent outside the board.", { title: "Lead is suppressed", type: "error" });
    return;
  }
  if (stage === "Opted out") {
    const confirmed = await confirmAction("Move this lead to Opted out and suppress queued SMS, email, and AI-call touches?", { title: "Opt out lead?", confirmLabel: "Opt out", danger: true });
    if (!confirmed) return;
    const result = await api(`/api/leads/${encodeURIComponent(leadId)}/optout`, { method: "POST", timeoutMs: 90000 });
    await refreshCrm({ skipAuthPrompt: true });
    toast(`Lead opted out. Suppressed ${result.pausedCount || 0} queued touches.`, "success");
    return;
  }
  await api(`/api/leads/${encodeURIComponent(leadId)}`, {
    method: "PUT",
    body: JSON.stringify(kanbanUpdatePayload(lead, stage)),
    skipAuthPrompt: true
  });
  await refreshCrm({ skipAuthPrompt: true });
  toast(`Moved ${lead.name || "lead"} to ${targetGroup}.`, "success");
}

function bindKanbanDrag() {
  const root = $("#pipelineBoard");
  if (!root) return;
  root.querySelectorAll(".kanban-card").forEach((card) => {
    card.addEventListener("dragstart", (event) => {
      state.kanbanDragLeadId = card.dataset.leadId;
      state.kanbanDragging = true;
      card.classList.add("is-dragging");
      event.dataTransfer.effectAllowed = "move";
      event.dataTransfer.setData("text/plain", card.dataset.leadId);
    });
    card.addEventListener("dragend", () => {
      card.classList.remove("is-dragging");
      root.querySelectorAll(".kanban-column").forEach((column) => column.classList.remove("is-drop-target"));
      window.setTimeout(() => {
        state.kanbanDragging = false;
        state.kanbanDragLeadId = "";
      }, 0);
    });
  });
  root.querySelectorAll(".kanban-column").forEach((column) => {
    column.addEventListener("dragover", (event) => {
      event.preventDefault();
      event.dataTransfer.dropEffect = "move";
      column.classList.add("is-drop-target");
    });
    column.addEventListener("dragleave", (event) => {
      if (!column.contains(event.relatedTarget)) column.classList.remove("is-drop-target");
    });
    column.addEventListener("drop", async (event) => {
      event.preventDefault();
      column.classList.remove("is-drop-target");
      const leadId = event.dataTransfer.getData("text/plain") || state.kanbanDragLeadId;
      if (!leadId) return;
      try {
        await moveLeadToKanbanStage(leadId, column.dataset.kanbanStage);
      } catch (error) {
        notify(error.message, { title: "Move failed", type: "error" });
      }
    });
  });
}

function renderKanban(leads) {
  const root = $("#pipelineBoard");
  if (!root) return;
  root.innerHTML = KANBAN_GROUPS.map((group) => {
    const items = leads.filter((lead) => kanbanGroupForLead(lead) === group.label).slice(0, 25);
    return `
      <section class="kanban-column" data-kanban-stage="${escapeHtml(group.stage)}">
        <header><h3>${escapeHtml(group.label)}</h3><span class="chip">${items.length}</span></header>
        ${items.map((lead) => `
          <article class="kanban-card" data-lead-id="${escapeHtml(lead.id)}" draggable="true" tabindex="0" title="Drag to another status column">
            <strong>${escapeHtml(lead.name || "Unnamed lead")}</strong>
            <p>${escapeHtml(lead.company || lead.email || "No company")}</p>
            <div class="metric-row"><span class="score-cell">${escapeHtml(lead.score || 0)}</span>${aiChips(lead)}</div>
            <p>${escapeHtml(lead.nextAction || "No next action")}</p>
          </article>
        `).join("") || `<div class="empty-state compact-empty"><span>No leads</span></div>`}
      </section>
    `;
  }).join("");
  bindKanbanDrag();
  bindLeadClicks();
}

function renderDncList(list = state.dnc) {
  const root = $("#dncList");
  if (!root) return;
  root.innerHTML = list.length ? list.map((lead) => `
    <div class="suppression-row" data-lead-id="${escapeHtml(lead.id || "")}">
      <div>
        <strong>${escapeHtml(lead.name || "Unnamed lead")}</strong>
        <p>${escapeHtml(lead.email || "No email")} / ${escapeHtml(lead.phone || "No phone")}</p>
      </div>
      <button type="button" class="secondary-button compact-action" data-optin-lead="${escapeHtml(lead.id || "")}">Opt back in</button>
    </div>
  `).join("") : `<div class="empty-state compact-empty"><span>No suppressed leads.</span></div>`;
}

function renderAiTestLeadOptions(leads = state.crmDb.leads || []) {
  const root = $("#aiTestLeadOptions");
  if (!root) return;
  root.innerHTML = leads.slice()
    .sort((a, b) => String(a.name || "").localeCompare(String(b.name || "")))
    .map((lead) => {
      const label = [lead.name || "Unnamed lead", lead.company, lead.email, lead.phone, lead.stage]
        .filter(Boolean)
        .join(" / ");
      return `<option value="${escapeHtml(lead.id)}" label="${escapeHtml(label)}"></option>`;
    }).join("");
}

function resolveAiTestLeadId(value) {
  const raw = String(value || "").trim();
  if (!raw) return "";
  const leads = state.crmDb.leads || [];
  const exact = leads.find((lead) => lead.id === raw);
  if (exact) return exact.id;
  const needle = raw.toLowerCase();
  const match = leads.find((lead) => [
    lead.name,
    lead.company,
    lead.email,
    lead.phone,
    lead.stage
  ].some((field) => String(field || "").toLowerCase().includes(needle)));
  return match ? match.id : raw;
}

function renderBulkToolbar() {
  const toolbar = $("#leadBulkToolbar");
  const count = $("#bulkSelectedCount");
  if (!toolbar || !count) return;
  const selectedCount = state.selectedLeadIds.size;
  toolbar.classList.toggle("hidden", selectedCount === 0);
  count.textContent = String(selectedCount);
}

async function runBulkLeadAction(action) {
  const leadIds = Array.from(state.selectedLeadIds);
  if (!leadIds.length) return;
  let value = "";
  if (action === "tag") value = await promptInput("Tag to add to selected leads", { title: "Bulk tag", placeholder: "vip" });
  if (action === "score") value = Number(await promptInput("Score to set for selected leads", { title: "Set score", placeholder: "80" }));
  if (action === "stage") value = await promptInput("Stage to set for selected leads", { title: "Set stage", placeholder: "Hot lead" });
  if (["tag", "score", "stage"].includes(action) && (value === false || value === "" || Number.isNaN(value))) return;
  if (action === "optout" || action === "delete") {
    const confirmed = await confirmAction(`${titleCase(action)} ${leadIds.length} selected leads?`, { title: `Bulk ${action}`, confirmLabel: titleCase(action), danger: true });
    if (!confirmed) return;
  }
  const result = await api("/api/leads/bulk", {
    method: "POST",
    body: JSON.stringify({ leadIds, action, value }),
    skipAuthPrompt: true
  });
  state.selectedLeadIds.clear();
  await refreshCrm({ skipAuthPrompt: true });
  toast(`Bulk action applied to ${result.applied || 0}. Skipped ${result.skipped || 0}.`, result.errors && result.errors.length ? "error" : "success");
}

function renderSegments() {
  const root = $("#segmentList");
  if (!root) return;
  root.innerHTML = state.segments.length ? state.segments.map((segment) => `
    <article class="segment-row ${segment.id === state.activeSegmentId ? "is-active" : ""}">
      <button type="button" data-segment-id="${escapeHtml(segment.id)}">
        <strong>${escapeHtml(segment.name || "Segment")}</strong>
        <span>${escapeHtml(segment.memberCount || 0)} leads</span>
      </button>
      <button class="text-button danger-text" type="button" data-delete-segment="${escapeHtml(segment.id)}">Delete</button>
    </article>
  `).join("") : `<div class="empty-state compact-empty"><span>No saved segments yet.</span></div>`;
  root.querySelectorAll("[data-segment-id]").forEach((button) => {
    button.addEventListener("click", () => applySegment(button.dataset.segmentId));
  });
  root.querySelectorAll("[data-delete-segment]").forEach((button) => {
    button.addEventListener("click", async () => {
      const confirmed = await confirmAction("Delete this saved segment?", { title: "Delete segment", confirmLabel: "Delete", danger: true });
      if (!confirmed) return;
      await api(`/api/segments/${encodeURIComponent(button.dataset.deleteSegment)}`, { method: "DELETE", skipAuthPrompt: true });
      await loadSegments();
    });
  });
}

async function loadSegments() {
  try {
    const result = await api("/api/segments", { skipAuthPrompt: true });
    state.segments = Array.isArray(result.segments) ? result.segments : Array.isArray(result) ? result : [];
  } catch {
    state.segments = [];
  }
  renderSegments();
}

function hydrateLeadFilters(query = {}) {
  $("#leadSearch").value = query.q || "";
  $("#leadStageFilter").value = Array.isArray(query.stages) ? query.stages[0] || "" : "";
  $("#leadAiStageFilter").value = Array.isArray(query.aiStages) ? query.aiStages[0] || "" : "";
  $("#leadAiIntentFilter").value = Array.isArray(query.aiIntents) ? query.aiIntents[0] || "" : "";
  $("#leadScoreMin").value = query.score && query.score.min !== undefined ? query.score.min : "";
  $("#leadScoreMax").value = query.score && query.score.max !== undefined ? query.score.max : "";
  $("#leadIndustryFilter").value = query.industry || "";
  $("#leadTagsFilter").value = Array.isArray(query.tags) ? query.tags.join(", ") : "";
  $("#leadHasReplied").value = query.hasReplied === true ? "true" : query.hasReplied === false ? "false" : "";
  $("#leadContactFilter").value = query.hasEmail ? "email" : query.hasPhone ? "phone" : "";
  state.leadSearch = $("#leadSearch").value;
  state.leadStageFilter = $("#leadStageFilter").value;
}

async function applySegment(segmentId) {
  const segment = state.segments.find((item) => item.id === segmentId);
  if (!segment) return;
  hydrateLeadFilters(segment.query || {});
  state.activeSegmentId = segmentId;
  await runLeadSearch();
  renderSegments();
}

async function saveCurrentSegment() {
  const query = leadSearchPayload();
  if (!hasActiveLeadFilters()) {
    notify("Add at least one lead filter before saving a segment.", { type: "error" });
    return;
  }
  const name = await promptInput("Name this saved segment", { title: "Save segment", placeholder: "Hot evaluators" });
  if (name === false || !String(name).trim()) return;
  await api("/api/segments", {
    method: "POST",
    body: JSON.stringify({ name: String(name).trim(), query }),
    skipAuthPrompt: true
  });
  await loadSegments();
  toast("Segment saved.", "success");
}

async function loadDnc() {
  try {
    const result = await api("/api/dnc", { skipAuthPrompt: true });
    state.dnc = Array.isArray(result.leads) ? result.leads : Array.isArray(result.items) ? result.items : Array.isArray(result) ? result : [];
    renderDncList();
  } catch {
    renderDncList([]);
  }
}

function currentRecommendationCampaignId() {
  return (state.lastCampaign && state.lastCampaign.id)
    || ((state.crmDb.campaigns || [])[0] && state.crmDb.campaigns[0].id)
    || "";
}

async function renderRecommendations(campaignId = currentRecommendationCampaignId()) {
  const root = $("#recommendationsPanel");
  if (!root) return;
  if (!campaignId) {
    root.innerHTML = "Launch or load a campaign to see performance recommendations.";
    return;
  }
  root.innerHTML = `<div class="recommendations-empty">Loading recommendations...</div>`;
  try {
    const data = await api(`/api/campaigns/${encodeURIComponent(campaignId)}/recommendations`, { skipAuthPrompt: true });
    const warnings = Array.isArray(data.warnings) ? data.warnings : [];
    const touches = Array.isArray(data.touches) ? data.touches : [];
    const touchRows = touches.map((touch, index) => {
      const rate = Number(touch.conversionRate || touch.replyRate || 0);
      const rateClass = rate > 0.2 ? "touch-good" : rate < 0.05 ? "touch-drag" : "";
      return `
        <tr class="${rateClass}">
          <td>${escapeHtml(index + 1)}</td>
          <td>${escapeHtml(touch.title || touch.channel || "Touch")}</td>
          <td>${escapeHtml(touch.delivered ?? touch.sent ?? 0)}</td>
          <td>${escapeHtml(touch.replied || 0)}</td>
          <td><span class="chip ${rateClass === "touch-good" ? "chip-green" : rateClass === "touch-drag" ? "chip-amber" : ""}">${escapeHtml(percent(rate))}</span></td>
        </tr>
      `;
    }).join("");
    root.innerHTML = `
      <div class="recommendation-list">
        <article class="severity-info"><strong>${escapeHtml(data.summary || "Recommendation summary")}</strong><p>${escapeHtml(data.aiAdvice || "No AI advice yet. More activity will improve recommendations.")}</p></article>
        ${touchRows ? `<article><strong>Per-touch reply rate</strong><div class="data-table-wrap"><table class="data-table compact-table"><thead><tr><th>#</th><th>Touch</th><th>Sent</th><th>Replies</th><th>Rate</th></tr></thead><tbody>${touchRows}</tbody></table></div></article>` : ""}
        ${warnings.length ? warnings.map((warning) => `
          <article class="severity-${escapeHtml(warning.severity || "info")}">
            <strong>${escapeHtml(titleCase(warning.severity || "info"))}</strong>
            <p>${escapeHtml(warning.message || "")}</p>
          </article>
        `).join("") : `<article><p>No warnings. Campaign health looks steady.</p></article>`}
      </div>
    `;
  } catch (error) {
    root.innerHTML = `<div class="recommendations-empty">Recommendations unavailable: ${escapeHtml(error.message)}</div>`;
  }
}

function renderCrmDashboard(db) {
  const leads = Array.isArray(db.leads) ? db.leads : [];
  const activities = Array.isArray(db.activities) ? db.activities : [];
  state.crmDb = { ...db, leads, activities };
  renderLeadsTable(leads);
  renderKanban(leads);
  renderAiTestLeadOptions(leads);
  renderRecentActivity(activities);
  renderCampaignControls();
  renderDncList();
  loadAnalytics();
  $("#activityFeed").innerHTML = activities.length
    ? activities.slice(0, 40).map(activityMarkup).join("")
    : `<div class="empty-state compact-empty"><strong>No activity yet</strong><span>Provider events, replies, and queued touches will appear here.</span></div>`;
  bindActivityClicks();
  renderRecommendations();
}
function bindLeadClicks() {
  document.querySelectorAll("[data-lead-id]").forEach((item) => {
    item.addEventListener("click", (event) => {
      if (state.kanbanDragging) return;
      if (event.target.closest("button,input,select,a")) return;
      openLeadEditor(item.dataset.leadId);
    });
    item.addEventListener("keydown", (event) => {
      if (event.key === "Enter") openLeadEditor(item.dataset.leadId);
    });
  });
  document.querySelectorAll("[data-lead-select]").forEach((input) => {
    input.addEventListener("click", (event) => event.stopPropagation());
    input.addEventListener("change", () => {
      if (input.checked) state.selectedLeadIds.add(input.dataset.leadSelect);
      else state.selectedLeadIds.delete(input.dataset.leadSelect);
      renderBulkToolbar();
    });
  });
  document.querySelector("[data-select-all-leads]")?.addEventListener("change", (event) => {
    const checked = event.currentTarget.checked;
    document.querySelectorAll("[data-lead-select]").forEach((input) => {
      input.checked = checked;
      if (checked) state.selectedLeadIds.add(input.dataset.leadSelect);
      else state.selectedLeadIds.delete(input.dataset.leadSelect);
    });
    renderBulkToolbar();
  });
  document.querySelectorAll("[data-ai-score-id]").forEach((button) => {
    button.addEventListener("click", async (event) => {
      event.stopPropagation();
      await scoreLeadWithAi(button.dataset.aiScoreId, button);
    });
  });
  document.querySelectorAll("[data-sort-score]").forEach((button) => {
    button.addEventListener("click", () => {
      state.leadSortDesc = !state.leadSortDesc;
      renderLeadsTable(state.crmDb.leads || []);
    });
  });
}

function threadIcon(entry) {
  if (entry.type === "ai_response" || entry.type === "ai_decision") return "🤖";
  if (entry.type === "enrichment") return "🔍";
  if (entry.type === "callback" || entry.type === "callback_scheduled") return "📅";
  if (entry.channel === "call") return "📞";
  if (entry.channel === "email") return "✉";
  if (entry.channel === "sms") return "💬";
  return "•";
}

function renderThreadFacts(facts = {}, lead = {}) {
  const merged = { ...facts, tags: lead.tags || facts.tags || [] };
  const factKeys = ["title", "timezone", "bestTime", "decisionTimeline", "budget", "location", "industry", "companySize", "linkedin", "domain", "enrichedAt", "enrichedBy", "lastEnrichmentAt", "aiReason", "replySentiment", "repliedAt", "optedOutAt"];
  const rows = factKeys.filter((key) => merged[key]).map((key) => {
    const value = key.toLowerCase().includes("at") ? compactDate(merged[key]) : merged[key];
    return `<div><span>${escapeHtml(titleCase(key))}</span><strong>${escapeHtml(value)}</strong></div>`;
  }).join("");
  const listKeys = ["objections", "competitors", "mentionedTopics", "mentionedUrls", "tags"];
  const lists = listKeys.filter((key) => Array.isArray(merged[key]) && merged[key].length).map((key) => `
    <div class="fact-chip-row"><strong>${escapeHtml(titleCase(key))}</strong>${merged[key].map((item) => `<span class="chip">${escapeHtml(item)}</span>`).join("")}</div>
  `).join("");
  return `
    <details class="lead-facts" open>
      <summary>Learned about this lead</summary>
      ${rows ? `<div class="fact-grid">${rows}</div>` : ""}
      ${lists}
      ${!rows && !lists ? `<p>Facts auto-learned from inbound replies will appear here.</p>` : ""}
    </details>
  `;
}

function renderCallCard(entry) {
  const duration = formatDuration(entry.callDurationMs);
  const isFailed = String(entry.type || "").startsWith("failed") || ["failed", "not_connected", "blocked"].includes(String(entry.status || ""));
  const chips = [
    duration ? `<span class="chip">${escapeHtml(duration)}</span>` : "",
    entry.userSentiment ? `<span class="chip ${callSentimentClass(entry.userSentiment)}">${escapeHtml(entry.userSentiment)}</span>` : "",
    entry.inVoicemail ? `<span class="chip chip-amber">Voicemail</span>` : "",
    entry.callSuccessful === true ? `<span class="chip chip-green">Successful</span>` : "",
    entry.callSuccessful === false || isFailed ? `<span class="chip chip-red">Needs review</span>` : "",
    entry.agentSource === "phone-number-default" ? `<span class="chip chip-amber">No agent override sent</span>` : ""
  ].filter(Boolean).join("");
  const agentLine = entry.agentUsed || entry.agentSource
    ? `<p class="activity-meta"><strong>Agent:</strong> ${escapeHtml(entry.agentUsed || "phone-number default")} (${escapeHtml(entry.agentSource || "unknown")})</p>`
    : "";
  const transcriptTurns = Array.isArray(entry.transcriptTurns) ? entry.transcriptTurns : [];
  const transcript = transcriptTurns.length
    ? transcriptTurns.map((turn) => `<p><strong>${escapeHtml(titleCase(turn.role || "speaker"))}:</strong> ${escapeHtml(turn.text || "")}</p>`).join("")
    : entry.transcript ? `<pre>${escapeHtml(entry.transcript)}</pre>` : "";
  if (isFailed && !entry.recordingUrl) {
    return `
      <div class="call-card call-card-failed">
        <div class="call-card-head">
          <strong>⚠ ${escapeHtml(entry.title || "Call did not connect")}</strong>
          <div class="metric-row">${chips}</div>
        </div>
        ${agentLine}
        <p>${escapeHtml(entry.disconnectionReason || entry.detail || "Call failed before a recording was available.")}</p>
      </div>
    `;
  }
  return `
    <div class="call-card ${entry.inVoicemail ? "call-card-voicemail" : ""}">
      <div class="call-card-head">
        <strong>${entry.inVoicemail ? "📭 Voicemail dropped" : "📞 Outbound call"}</strong>
        <div class="metric-row">${chips}</div>
      </div>
      ${entry.recordingUrl && !entry.inVoicemail ? `<audio controls preload="none" src="${escapeHtml(entry.recordingUrl)}"></audio>` : ""}
      ${agentLine}
      ${entry.callSummary ? `<p><strong>AI summary:</strong> ${escapeHtml(entry.callSummary)}</p>` : ""}
      ${entry.disconnectionReason ? `<p class="activity-meta">Disconnected: ${escapeHtml(entry.disconnectionReason)}</p>` : ""}
      ${entry.callLogUrl ? `<a class="text-button call-log-link" href="${escapeHtml(entry.callLogUrl)}" target="_blank" rel="noopener">Open Retell log</a>` : ""}
      ${transcript ? `<details class="transcript-panel"><summary>Show transcript${transcriptTurns.length ? ` (${escapeHtml(transcriptTurns.length)} turns)` : ""}</summary>${transcript}</details>` : ""}
    </div>
  `;
}

function renderThreadBody(entry) {
  if (entry.channel === "call") return renderCallCard(entry);
  if (String(entry.type || "").startsWith("failed")) {
    return `<p class="thread-failed">${lineBreaks(entry.body || entry.detail || entry.status || "")}</p>`;
  }
  if (entry.type === "enrichment" || entry.type === "ai_decision" || entry.type === "paused" || entry.type === "callback_scheduled") {
    return `<p>${lineBreaks(entry.detail || entry.body || entry.status || "")}</p>`;
  }
  return `
    ${entry.subject ? `<p class="thread-subject">${escapeHtml(entry.subject)}</p>` : ""}
    <p>${lineBreaks(entry.body || entry.detail || entry.status || "")}</p>
  `;
}

function renderLeadThread(thread = []) {
  const root = $("#leadThreadPanel");
  if (!root) return;
  const byId = new Map(thread.map((entry) => [entry.id, entry]));
  root.innerHTML = `
    <div class="lead-thread-head">
      <strong>Conversation thread</strong>
      <span>${escapeHtml(thread.length)} entries</span>
    </div>
    ${thread.length ? thread.map((entry) => `
      <article class="thread-entry thread-${escapeHtml(entry.direction || "system")}">
        <div class="thread-bubble">
          <div class="thread-meta">
            <span>${escapeHtml(threadIcon(entry))}</span>
            <strong>${escapeHtml(entry.title || titleCase(entry.type || entry.status || "Thread entry"))}</strong>
            <small>${escapeHtml(compactDate(entry.dueAt || entry.at))}</small>
          </div>
          ${renderThreadBody(entry)}
          ${entry.replyToActivityId ? `<p class="reply-link">In reply to: ${escapeHtml((byId.get(entry.replyToActivityId) || {}).title || entry.replyToActivityId)}</p>` : ""}
          <div class="metric-row">
            <span class="chip">${escapeHtml(titleCase(entry.type || entry.status || ""))}</span>
            ${entry.campaignName ? `<span class="chip">${escapeHtml(entry.campaignName)}</span>` : ""}
            ${entry.branch ? `<span class="chip chip-indigo">${escapeHtml(titleCase(entry.branch))} branch</span>` : ""}
            ${entry.variantIndex !== null && entry.variantIndex !== undefined ? `<span class="chip">Variant ${escapeHtml(Number(entry.variantIndex) + 1)}</span>` : ""}
          </div>
        </div>
      </article>
    `).join("") : `<div class="empty-state compact-empty"><span>No conversation activity for this lead yet.</span></div>`}
  `;
}

function renderUpcomingCallback(lead, thread = []) {
  const root = $("#leadUpcomingCallback");
  if (!root) return;
  const callback = thread
    .filter((entry) => (entry.provider === "callback" || entry.type === "callback") && entry.status === "queued" && entry.dueAt)
    .sort((a, b) => new Date(a.dueAt).getTime() - new Date(b.dueAt).getTime())[0];
  if (!callback) {
    root.classList.add("hidden");
    root.innerHTML = "";
    return;
  }
  root.classList.remove("hidden");
  root.innerHTML = `
    <div>
      <strong>Callback to ${escapeHtml(lead.name || "lead")} at ${escapeHtml(compactDate(callback.dueAt))}</strong>
      <p>Lead-requested call, ${escapeHtml(relativeDate(callback.dueAt))}. ${escapeHtml(callback.detail || "")}</p>
    </div>
    <button class="secondary mini danger-soft" type="button" data-callback-cancel="${escapeHtml(callback.id)}">Cancel callback</button>
  `;
  root.querySelector("[data-callback-cancel]")?.addEventListener("click", async (event) => {
    const activityId = event.currentTarget.dataset.callbackCancel;
    const confirmed = await confirmAction("Cancel this lead-requested callback?", { title: "Cancel callback?", confirmLabel: "Cancel callback", danger: true });
    if (!confirmed) return;
    await api(`/api/activities/${encodeURIComponent(activityId)}`, {
      method: "PUT",
      body: JSON.stringify({
        title: callback.title,
        scheduledFor: callback.scheduledFor || "cancelled",
        subject: callback.subject || "",
        body: callback.body || "",
        html: "",
        status: "cancelled"
      })
    });
    await refreshCrm({ skipAuthPrompt: true });
    await openLeadEditor(lead.id);
    toast("Callback cancelled.", "success");
  });
}

async function openLeadEditor(leadId) {
  const detail = await api(`/api/leads/${encodeURIComponent(leadId)}/thread`);
  const lead = detail.lead || {};
  const facts = detail.facts || {};
  const thread = Array.isArray(detail.thread) ? detail.thread : [];
  state.currentLeadDetail = lead;
  $("#leadEditorId").value = lead.id;
  $("#leadEditorName").value = lead.name || "";
  $("#leadEditorCompany").value = lead.company || "";
  $("#leadEditorEmail").value = lead.email || "";
  $("#leadEditorPhone").value = lead.phone || "";
  $("#leadEditorStage").value = lead.stage || "New";
  $("#leadEditorScore").value = lead.score || 0;
  $("#leadEditorSource").value = lead.source || "";
  $("#leadEditorOwner").value = lead.owner || "";
  $("#leadEditorTags").value = (lead.tags || []).join(", ");
  $("#leadEditorNextAction").value = lead.nextAction || "";
  $("#leadEditorNotes").value = lead.notes || "";
  const intel = $("#leadIntelPanel");
  if (intel) {
    intel.innerHTML = `
      <div class="lead-thread-header">
        <div>
          <h3>${escapeHtml(lead.name || "Lead")}</h3>
          <p>${escapeHtml([lead.company, lead.email, lead.phone].filter(Boolean).join(" / ") || "No contact details")}</p>
        </div>
        <div class="metric-row">
          <span class="score-cell">${escapeHtml(facts.score || lead.score || 0)}</span>
          ${facts.aiStage ? `<span class="chip ${chipClass(facts.aiStage)}" title="${escapeHtml(facts.aiReason || "")}">${escapeHtml(titleCase(facts.aiStage))}</span>` : ""}
          ${facts.aiIntent ? `<span class="chip ${chipClass(facts.aiIntent)}" title="Confidence ${escapeHtml(Math.round(Number(facts.aiConfidence || 0) * 100))}%">${escapeHtml(titleCase(facts.aiIntent))}</span>` : ""}
          ${facts.optedOut ? `<span class="chip chip-red">Opted out</span>` : ""}
        </div>
      </div>
      ${facts.aiReason ? `<p><strong>AI reason:</strong> ${escapeHtml(facts.aiReason)}</p>` : `<p>No AI reason yet. Refresh AI score after a reply lands.</p>`}
      ${renderThreadFacts(facts, lead)}
    `;
  }
  renderUpcomingCallback(lead, thread);
  renderLeadThread(thread);
  $("#leadModal").classList.remove("hidden");
}

function closeLeadEditor() {
  $("#leadModal").classList.add("hidden");
}

function bindActivityClicks() {
  document.querySelectorAll("[data-activity-id]").forEach((item) => {
    item.addEventListener("click", () => openActivityEditor(item.dataset.activityId));
    item.addEventListener("keydown", (event) => {
      if (event.key === "Enter") openActivityEditor(item.dataset.activityId);
    });
  });
}

function setEditorVisibility(channel) {
  const isEmail = channel === "email";
  $("#editorSubjectWrap").classList.toggle("hidden", !isEmail);
  $("#editorHtmlWrap").classList.toggle("hidden", !isEmail);
}

function renderActivityVariants(channel = "sms") {
  const root = $("#editorVariants");
  if (!root) return;
  root.innerHTML = (state.currentActivityVariants || []).map((variant, index) => `
    <div class="variant-card" data-activity-variant="${index}">
      <strong>Variant ${index + 1}</strong>
      ${channel === "email" ? `<input data-activity-variant-field="subject" placeholder="Subject" value="${escapeHtml(variant.subject || "")}">` : ""}
      <textarea data-activity-variant-field="body" rows="4" placeholder="Variant body">${escapeHtml(variant.body || "")}</textarea>
      ${channel === "email" ? `<textarea data-activity-variant-field="html" rows="4" placeholder="Variant HTML">${escapeHtml(variant.html || "")}</textarea>` : ""}
      <button class="secondary mini danger-soft" type="button" data-remove-activity-variant="${index}">Remove variant</button>
    </div>
  `).join("");
  root.querySelectorAll("[data-activity-variant]").forEach((node) => {
    const index = Number(node.dataset.activityVariant);
    node.querySelectorAll("[data-activity-variant-field]").forEach((input) => {
      input.addEventListener("input", () => {
        state.currentActivityVariants[index][input.dataset.activityVariantField] = input.value;
      });
    });
  });
  root.querySelectorAll("[data-remove-activity-variant]").forEach((button) => {
    button.addEventListener("click", () => {
      state.currentActivityVariants.splice(Number(button.dataset.removeActivityVariant), 1);
      renderActivityVariants(channel);
    });
  });
}

async function openActivityEditor(activityId) {
  const activity = await api(`/api/activities/${encodeURIComponent(activityId)}`);
  $("#editorId").value = activity.id;
  $("#editorChannel").textContent = `${activity.channel} / ${activity.status}`;
  $("#editorTitle").value = activity.title || "";
  $("#editorScheduledFor").value = activity.scheduledFor || "";
  $("#editorSubject").value = activity.subject || "";
  $("#editorBody").value = activity.body || "";
  $("#editorHtml").value = activity.html || "";
  state.currentActivityVariants = Array.isArray(activity.variants) ? activity.variants : [];
  renderActivityVariants(activity.channel);
  $("#editorNote").textContent = activity.detail || "Edit this touch before it runs.";
  setEditorVisibility(activity.channel);
  $("#activityModal").classList.remove("hidden");
  if (shouldAutoGenerate(activity)) {
    $("#editorNote").textContent = "Generating AI copy for this older queued touch...";
    await rewriteCurrentActivity($("#rewriteActivityTop"));
  }
}

function closeActivityEditor() {
  $("#activityModal").classList.add("hidden");
}

function shouldAutoGenerate(activity) {
  if (!["queued", "waiting_email", "paused_call_not_connected", "failed", "blocked"].includes(activity.status)) return false;
  const body = String(activity.body || "");
  const html = String(activity.html || "");
  if (activity.channel === "email" && (!activity.subject || !html || html.trim() === "<div>...</div>")) return true;
  return /turn cold interest|quick idea|close the loop|simple path/i.test(body);
}

async function rewriteCurrentActivity(button) {
  const id = $("#editorId").value;
  if (!id) return;
  const original = button.textContent;
  button.disabled = true;
  button.textContent = "Generating";
  try {
    const activity = await api(`/api/activities/${encodeURIComponent(id)}/rewrite`, { method: "POST" });
    $("#editorChannel").textContent = `${activity.channel} / ${activity.status}`;
    $("#editorTitle").value = activity.title || "";
    $("#editorScheduledFor").value = activity.scheduledFor || "";
    $("#editorSubject").value = activity.subject || "";
    $("#editorBody").value = activity.body || "";
    $("#editorHtml").value = activity.html || "";
    $("#editorNote").textContent = activity.detail || "AI rewrite ready.";
    await refreshCrm();
  } catch (error) {
    notify(error.message, { type: "error" });
  } finally {
    button.disabled = false;
    button.textContent = original;
  }
}

async function api(path, options = {}) {
  const timeoutMs = options.timeoutMs || 45000;
  const { timeoutMs: _timeoutMs, headers = {}, skipAuthPrompt = false, ...fetchOptions } = options;
  const baseHeaders = { "content-type": "application/json", ...headers };
  const token = sessionStorage.getItem(ADMIN_TOKEN_KEY);
  if (token && !baseHeaders.authorization && !baseHeaders.Authorization) {
    baseHeaders.authorization = `Bearer ${token}`;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(path, {
      ...fetchOptions,
      headers: baseHeaders,
      signal: fetchOptions.signal || controller.signal
    });
    const text = await response.text();
    const json = text ? JSON.parse(text) : {};
    if (response.status === 401 && !skipAuthPrompt) {
      sessionStorage.removeItem(ADMIN_TOKEN_KEY);
      const nextToken = await promptAdminToken();
      if (nextToken) {
        sessionStorage.setItem(ADMIN_TOKEN_KEY, nextToken);
        return api(path, { ...options, skipAuthPrompt: true });
      }
    }
    if (!response.ok) throw new Error(json.error || "Request failed.");
    return json;
  } catch (error) {
    if (error.name === "AbortError") throw new Error("Request timed out. Please try again.");
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

function promptAdminToken() {
  return dialog({
    title: "Admin token needed",
    message: "This action reads or changes protected CRM data. Enter the admin API token for this Vercel app.",
    input: { type: "password", label: "Admin API token", placeholder: "Bearer token" },
    confirmLabel: "Unlock"
  });
}

async function refreshCrm(options = {}) {
  const skipAuthPrompt = Boolean(options.skipAuthPrompt);
  const db = await api("/api/crm", { skipAuthPrompt });
  renderCrmDashboard(db);
  loadDnc();
  loadTemplates({ skipAuthPrompt });
  loadSegments();
  loadCampaignTemplates();
  loadActivityPage(true, { skipAuthPrompt });
}

function showView(view) {
  state.currentView = view || "builder";
  document.querySelectorAll("[data-view-panel]").forEach((panel) => {
    panel.classList.toggle("is-active", panel.dataset.viewPanel === state.currentView);
  });
  document.querySelectorAll("[data-view]").forEach((button) => {
    button.classList.toggle("is-active", button.dataset.view === state.currentView);
  });
  window.requestAnimationFrame(() => {
    const scrollRoot = document.scrollingElement || document.documentElement;
    scrollRoot.scrollTo({ top: 0, left: 0, behavior: "auto" });
  });
}

// --- First-run onboarding ----------------------------------------------------
const ONBOARDING_KEY = "dfm:onboarded:v1";
let onboarding = { open: false, step: 0 };

function checklistItem({ title, detail, ok, actionLabel }) {
  const badgeClass = ok ? "ok" : "blocked";
  const badgeText = ok ? "Ready" : (actionLabel || "Needs setup");
  return `<div class="onboarding-check">
    <div>
      <strong>${escapeHtml(title)}</strong>
      <small>${escapeHtml(detail || "")}</small>
    </div>
    <span class="onboarding-badge ${badgeClass}">${escapeHtml(badgeText)}</span>
  </div>`;
}

function onboardingSteps() {
  const status = state.latestProviderStatus || {};
  const providerReady = (k) => Boolean(status[k] && status[k].ready);
  const briefOk = () => {
    const d = String($("#description")?.value || "").trim();
    const a = String($("#audience")?.value || "").trim();
    const o = String($("#offer")?.value || "").trim();
    return d.length >= 10 && a.length >= 2 && o.length >= 2;
  };
  const leadsOk = () => {
    try {
      const leads = collectLeads();
      return leads.some((l) => (l.phone && String(l.phone).trim()) || (l.email && String(l.email).trim()));
    } catch {
      return false;
    }
  };
  return [
    {
      title: "Connect live channels",
      help: "Add your provider keys so the system can call, text, and email.",
      view: "settings",
      checklist: () => ([
        { title: "Email", detail: "Resend configured", ok: providerReady("email"), actionLabel: "Add key" },
        { title: "SMS", detail: "Telnyx or Twilio configured", ok: providerReady("sms"), actionLabel: "Add key" },
        { title: "Calls", detail: "Retell configured", ok: providerReady("calls"), actionLabel: "Add key" },
        { title: "AI", detail: "Claude configured (used for generation)", ok: providerReady("ai"), actionLabel: "Add key" }
      ]),
      canNext: () => providerReady("ai") && (providerReady("calls") || providerReady("sms") || providerReady("email")),
      nextHint: "Connect at least AI + one delivery channel to continue."
    },
    {
      title: "Write a campaign brief",
      help: "Describe the campaign once. We use this to generate the plan and copy.",
      view: "builder",
      checklist: () => ([
        { title: "Campaign direction", detail: "What are you selling / why?", ok: String($("#description")?.value || "").trim().length >= 10, actionLabel: "Add direction" },
        { title: "Audience", detail: "Who is this for?", ok: String($("#audience")?.value || "").trim().length >= 2, actionLabel: "Add audience" },
        { title: "Offer", detail: "What’s the next step / incentive?", ok: String($("#offer")?.value || "").trim().length >= 2, actionLabel: "Add offer" }
      ]),
      canNext: () => briefOk(),
      nextHint: "Add direction, audience, and offer to continue."
    },
    {
      title: "Add leads",
      help: "Import a CSV or add one test lead. Nothing sends until you launch.",
      view: "builder",
      checklist: () => ([
        { title: "At least one contact", detail: "Phone or email required", ok: leadsOk(), actionLabel: "Add lead" }
      ]),
      canNext: () => leadsOk(),
      nextHint: "Add at least one lead with a phone or email."
    },
    {
      title: "Generate, review, launch",
      help: "Generate the plan, then launch the immediate wave (call + SMS + email), then drip continues.",
      view: "builder",
      checklist: () => ([
        { title: "Generate plan", detail: "Creates your touch map", ok: Boolean(state.lastCampaign && state.planSteps && state.planSteps.length), actionLabel: "Generate" },
        { title: "Launch", detail: "Starts the first wave", ok: false, actionLabel: "Launch" }
      ]),
      canNext: () => true,
      nextHint: ""
    }
  ];
}

function renderOnboarding() {
  const modal = $("#onboardingModal");
  if (!modal) return;
  const steps = onboardingSteps();
  const step = steps[Math.max(0, Math.min(onboarding.step, steps.length - 1))];

  $("#onboardingStepMeta").textContent = `Step ${onboarding.step + 1} of ${steps.length}`;
  $("#onboardingStepTitle").textContent = step.title;
  $("#onboardingStepHelp").textContent = step.help;

  const rail = $("#onboardingStepRail");
  if (rail) {
    rail.querySelectorAll(".onboarding-pill").forEach((pill, idx) => {
      pill.classList.toggle("is-active", idx === onboarding.step);
    });
  }

  const list = $("#onboardingChecklist");
  if (list) {
    const items = step.checklist().map((item) => checklistItem(item)).join("");
    list.innerHTML = items;
  }

  $("#onboardingBack").disabled = onboarding.step === 0;
  $("#onboardingNext").querySelector("span").textContent = onboarding.step === steps.length - 1 ? "Done" : "Next";

  showView(step.view);
}

function openOnboarding(stepIndex = 0) {
  const modal = $("#onboardingModal");
  if (!modal) return;
  onboarding = { open: true, step: stepIndex };
  modal.classList.remove("hidden");
  renderOnboarding();
}

function closeOnboarding(markDone = false) {
  const modal = $("#onboardingModal");
  if (!modal) return;
  modal.classList.add("hidden");
  onboarding.open = false;
  if (markDone) {
    try { window.localStorage.setItem(ONBOARDING_KEY, "1"); } catch { /* ignore */ }
  }
}

function initOnboarding() {
  const modal = $("#onboardingModal");
  if (!modal) return;
  $("#onboardingClose")?.addEventListener("click", () => closeOnboarding(false));
  $("#onboardingSkip")?.addEventListener("click", () => closeOnboarding(true));
  $("#onboardingBack")?.addEventListener("click", () => { onboarding.step = Math.max(0, onboarding.step - 1); renderOnboarding(); });
  $("#onboardingNext")?.addEventListener("click", () => {
    const steps = onboardingSteps();
    const step = steps[onboarding.step];
    if (onboarding.step < steps.length - 1) {
      if (!step.canNext()) {
        notify(step.nextHint || "Complete this step to continue.", { type: "error" });
        return;
      }
      onboarding.step += 1;
      renderOnboarding();
      return;
    }
    closeOnboarding(true);
    toast("You're ready. Generate a plan, review it, then launch.", "success");
  });

  let done = false;
  try { done = window.localStorage.getItem(ONBOARDING_KEY) === "1"; } catch { done = false; }
  if (!done) {
    // Slight delay so initial render + status pills are visible.
    window.setTimeout(() => openOnboarding(0), 350);
  }
}

function setCommandHeaderCollapsed(collapsed) {
  const header = document.querySelector(".command-header");
  const button = $("#toggleCommandHeader");
  if (!header || !button) return;
  header.classList.toggle("is-collapsed", collapsed);
  button.textContent = collapsed ? "Show overview" : "Hide overview";
  button.setAttribute("aria-expanded", collapsed ? "false" : "true");
  try {
    window.localStorage.setItem(COMMAND_HEADER_COLLAPSED_KEY, collapsed ? "1" : "0");
  } catch { /* localStorage can be unavailable in private contexts */ }
}

function initCommandHeaderToggle() {
  let collapsed = false;
  try {
    collapsed = window.localStorage.getItem(COMMAND_HEADER_COLLAPSED_KEY) === "1";
  } catch { /* ignore storage failures */ }
  setCommandHeaderCollapsed(collapsed);
  $("#toggleCommandHeader")?.addEventListener("click", () => {
    setCommandHeaderCollapsed(!document.querySelector(".command-header")?.classList.contains("is-collapsed"));
  });
}

function setSidebarCollapsed(collapsed) {
  const button = $("#toggleSidebar");
  document.body.classList.toggle("sidebar-collapsed", collapsed);
  if (button) {
    button.setAttribute("aria-expanded", collapsed ? "false" : "true");
    button.title = collapsed ? "Expand sidebar" : "Collapse sidebar";
    const icon = button.querySelector("span");
    if (icon) icon.textContent = collapsed ? "›" : "‹";
  }
  try {
    window.localStorage.setItem(SIDEBAR_COLLAPSED_KEY, collapsed ? "1" : "0");
  } catch { /* localStorage can be unavailable in private contexts */ }
}

function initSidebarToggle() {
  let collapsed = false;
  try {
    collapsed = window.localStorage.getItem(SIDEBAR_COLLAPSED_KEY) === "1";
  } catch { /* ignore storage failures */ }
  setSidebarCollapsed(collapsed);
  $("#toggleSidebar")?.addEventListener("click", () => {
    setSidebarCollapsed(!document.body.classList.contains("sidebar-collapsed"));
  });
}

function initNav() {
  initCommandHeaderToggle();
  initSidebarToggle();
  document.querySelectorAll("[data-view]").forEach((button) => {
    button.addEventListener("click", () => showView(button.dataset.view));
  });
  document.querySelectorAll("[data-jump-view]").forEach((button) => {
    button.addEventListener("click", () => showView(button.dataset.jumpView));
  });
  const search = $("#leadSearch");
  if (search) {
    search.addEventListener("input", () => {
      state.leadSearch = search.value;
      renderLeadsTable(state.crmDb.leads || []);
    });
  }
  const stage = $("#leadStageFilter");
  if (stage) {
    stage.addEventListener("change", () => {
      state.leadStageFilter = stage.value;
      renderLeadsTable(state.crmDb.leads || []);
    });
  }
  $("#runLeadSearch")?.addEventListener("click", () => runLeadSearch().catch((error) => notify(error.message, { type: "error" })));
  $("#clearLeadFilters")?.addEventListener("click", clearLeadFilters);
  $("#saveSegment")?.addEventListener("click", () => saveCurrentSegment().catch((error) => notify(error.message, { type: "error" })));
  $("#refreshSegments")?.addEventListener("click", loadSegments);
  $("#clearBulkSelection")?.addEventListener("click", () => {
    state.selectedLeadIds.clear();
    renderLeadsTable(state.crmDb.leads || []);
  });
  document.querySelectorAll("[data-bulk-action]").forEach((button) => {
    button.addEventListener("click", () => runBulkLeadAction(button.dataset.bulkAction).catch((error) => notify(error.message, { type: "error" })));
  });
}

async function scoreLeadWithAi(leadId, button) {
  if (!leadId) return;
  const original = button ? button.textContent : "";
  if (button) {
    button.disabled = true;
    button.textContent = "Scoring";
  }
  try {
    await api(`/api/leads/${encodeURIComponent(leadId)}/ai-score`, { method: "POST" });
    await refreshCrm({ skipAuthPrompt: true });
    notify("AI score refreshed.", { type: "success" });
  } catch (error) {
    notify(error.message, { type: "error" });
  } finally {
    if (button) {
      button.disabled = false;
      button.textContent = original;
    }
  }
}

async function rescoreEndpoint(path, button, label) {
  const original = button.textContent;
  button.disabled = true;
  button.textContent = "Scoring";
  try {
    await api(path, { method: "POST" });
    await refreshCrm({ skipAuthPrompt: true });
    notify(label, { type: "success" });
  } catch (error) {
    notify(error.message, { type: "error" });
  } finally {
    button.disabled = false;
    button.textContent = original;
  }
}

function currentBrief() {
  return {
    description: $("#description").value,
    audience: $("#audience").value,
    offer: $("#offer").value,
    bookingUrl: $("#bookingUrl") ? $("#bookingUrl").value : ""
  };
}

function briefSignature() {
  const brief = currentBrief();
  return JSON.stringify({
    description: brief.description.trim(),
    audience: brief.audience.trim(),
    offer: brief.offer.trim(),
    bookingUrl: brief.bookingUrl.trim()
  });
}

function markPlanStale() {
  if (!state.lastCampaign) return;
  if (state.lastPlanSignature === briefSignature()) return;
  $("#campaignName").textContent = "Plan needs regeneration";
  $("#campaignSummary").textContent = "The campaign brief changed. Generate a fresh plan so every call, SMS, and email follows the current prompt.";
  $("#touchMap").innerHTML = "";
  state.lastCampaign = null;
  state.lastPlanSignature = "";
  state.planSteps = [];
}

function toast(message, type = "info") {
  const id = "toast";
  let node = document.getElementById(id);
  if (!node) {
    node = document.createElement("div");
    node.id = id;
    node.className = "toast hidden";
    document.body.appendChild(node);
  }
  node.className = `toast ${type}`;
  node.textContent = message;
  node.classList.remove("hidden");
  clearTimeout(toast._t);
  toast._t = setTimeout(() => node.classList.add("hidden"), 3200);
}

// ----- Modal dialog primitives (replace native alert/confirm/prompt) -----
// Async, accessible, keyboard-friendly. ESC cancels, Enter submits, focus is
// trapped inside the modal until it closes.

function ensureDialogRoot() {
  let root = document.getElementById("dlgRoot");
  if (!root) {
    root = document.createElement("div");
    root.id = "dlgRoot";
    document.body.appendChild(root);
  }
  return root;
}

function dialog({ title = "", message = "", input = null, confirmLabel = "OK", cancelLabel = "Cancel", danger = false, hideCancel = false }) {
  return new Promise((resolve) => {
    const root = ensureDialogRoot();
    const overlay = document.createElement("div");
    overlay.className = "dlg-overlay";
    const lastFocus = document.activeElement;
    const inputId = input ? `dlg-input-${Math.random().toString(36).slice(2, 8)}` : "";
    overlay.innerHTML = `
      <div class="dlg-card" role="dialog" aria-modal="true" aria-labelledby="dlg-title">
        ${title ? `<h3 id="dlg-title" class="dlg-title">${escapeHtml(title)}</h3>` : ""}
        ${message ? `<p class="dlg-message">${escapeHtml(message).replaceAll("\n", "<br>")}</p>` : ""}
        ${input ? `<label class="dlg-label" for="${inputId}">${escapeHtml(input.label || "")}</label>
          <input id="${inputId}" class="dlg-input" type="${escapeHtml(input.type || "text")}" value="${escapeHtml(input.defaultValue || "")}" placeholder="${escapeHtml(input.placeholder || "")}" autocomplete="off" />` : ""}
        <div class="dlg-actions">
          ${hideCancel ? "" : `<button type="button" class="secondary" data-act="cancel">${escapeHtml(cancelLabel)}</button>`}
          <button type="button" class="${danger ? "launch dlg-danger" : "launch"}" data-act="confirm">${escapeHtml(confirmLabel)}</button>
        </div>
      </div>
    `;
    root.appendChild(overlay);

    const inputEl = inputId ? overlay.querySelector(`#${inputId}`) : null;
    const confirmBtn = overlay.querySelector('[data-act="confirm"]');
    const cancelBtn = overlay.querySelector('[data-act="cancel"]');
    (inputEl || confirmBtn).focus();
    if (inputEl) inputEl.select();

    function close(value) {
      document.removeEventListener("keydown", onKey);
      overlay.remove();
      try { lastFocus && lastFocus.focus && lastFocus.focus(); } catch { /* ignore */ }
      resolve(value);
    }
    function onKey(e) {
      if (e.key === "Escape") { e.preventDefault(); close(hideCancel ? true : false); }
      if (e.key === "Enter" && (e.target === inputEl || e.target === confirmBtn)) {
        e.preventDefault();
        close(input ? inputEl.value : true);
      }
      if (e.key === "Tab") {
        // Trap focus between cancel/input/confirm.
        const focusable = [inputEl, cancelBtn, confirmBtn].filter(Boolean);
        const i = focusable.indexOf(document.activeElement);
        const next = e.shiftKey ? (i <= 0 ? focusable.length - 1 : i - 1) : ((i + 1) % focusable.length);
        focusable[next].focus();
        e.preventDefault();
      }
    }
    document.addEventListener("keydown", onKey);

    overlay.addEventListener("click", (e) => { if (e.target === overlay) close(hideCancel ? true : false); });
    confirmBtn.addEventListener("click", () => close(input ? inputEl.value : true));
    if (cancelBtn) cancelBtn.addEventListener("click", () => close(false));
  });
}

function notify(message, { title = "Heads up", type = "info" } = {}) {
  // Short non-error messages still go through the toast for polish; errors and
  // important notices use the modal so they are not missed.
  if (type === "error") return dialog({ title, message, hideCancel: true, confirmLabel: "OK" });
  toast(message, type);
  return Promise.resolve(true);
}

function confirmAction(message, { title = "Confirm", confirmLabel = "Confirm", danger = false } = {}) {
  return dialog({ title, message, confirmLabel, danger });
}

function promptInput(message, { title = "Input needed", defaultValue = "", placeholder = "" } = {}) {
  return dialog({ title, message, input: { defaultValue, placeholder, label: message }, confirmLabel: "Save" });
}

async function configureIntegration(key) {
  const item = INTEGRATIONS.find((entry) => entry.key === key);
  if (!item) return;
  const settings = state.latestSettings || {};
  const configured = Boolean(settings.configured && settings.configured[key]);
  const currentValue = item.publicValue && settings.publicValues ? settings.publicValues[key] || "" : "";
  const value = await dialog({
    title: `Configure ${item.label}`,
    message: `${item.help}\n\n${configured && !item.publicValue ? "This is already configured. Enter a new value only if you want to replace it." : "Paste the value below and save."}`,
    input: {
      label: item.inputLabel,
      type: item.publicValue ? "text" : "password",
      defaultValue: currentValue,
      placeholder: configured && !item.publicValue ? "Configured - enter new value to replace" : item.placeholder
    },
    confirmLabel: configured ? "Update" : "Save"
  });
  if (value === false) return;
  const trimmed = String(value || "").trim();
  if (!trimmed) {
    notify(`${item.label} was not changed. Paste a value to configure it.`, { type: "error" });
    return;
  }
  try {
    const next = await api("/api/settings", {
      method: "POST",
      body: JSON.stringify({ [key]: trimmed })
    });
    applySettings(next);
    if (key.startsWith("RETELL_")) await loadAgents({ skipAuthPrompt: true });
    notify(`${item.label} configured.`, { type: "success" });
  } catch (error) {
    notify(error.message, { type: "error" });
  }
}

function chooseRetellAgent(agents = [], current = "") {
  return new Promise((resolve) => {
    const root = ensureDialogRoot();
    const overlay = document.createElement("div");
    overlay.className = "dlg-overlay";
    const lastFocus = document.activeElement;
    const promptAgent = recommendedPromptAgent(agents);
    let selected = current || promptAgent?.id || "";
    const promptAgentRow = promptAgent ? `
      <button class="agent-choice agent-choice-generated ${String(promptAgent.id) === selected ? "is-selected" : ""}" type="button" data-agent-id="${escapeHtml(promptAgent.id)}" aria-pressed="${String(promptAgent.id) === selected ? "true" : "false"}">
        <span>
          <strong>Generated from this campaign prompt</strong>
          <small>Uses ${escapeHtml(promptAgent.name || "a published Retell agent")} as the call engine, then syncs the campaign script before calls.</small>
        </span>
        <em>${String(promptAgent.id) === selected ? "Selected" : "Choose"}</em>
      </button>
    ` : "";
    const agentRows = agents.filter((agent) => String(agent.id || "") !== String(promptAgent?.id || "")).slice(0, 16).map((agent) => {
      const idValue = String(agent.id || "");
      const name = agent.name || agent.status || "Retell agent";
      const isSelected = idValue === selected;
      return `
        <button class="agent-choice ${isSelected ? "is-selected" : ""}" type="button" data-agent-id="${escapeHtml(idValue)}" aria-pressed="${isSelected ? "true" : "false"}">
          <span>
            <strong>${escapeHtml(name)}</strong>
            <small>${escapeHtml(idValue)}</small>
          </span>
          <em>${isSelected ? "Selected" : "Choose"}</em>
        </button>
      `;
    }).join("");
    overlay.innerHTML = `
      <div class="dlg-card agent-picker" role="dialog" aria-modal="true" aria-labelledby="agent-picker-title">
        <h3 id="agent-picker-title" class="dlg-title">Change Retell agent</h3>
        <p class="dlg-message">Choose the prompt-generated caller or the base Retell agent this campaign should use.</p>
        <div class="agent-choice-list">
          ${promptAgentRow}
          ${agentRows || `<div class="empty-state compact-empty"><span>No Retell agents loaded. Paste an agent ID below.</span></div>`}
        </div>
        <details class="manual-agent-entry">
          <summary>Paste agent ID manually</summary>
          <input class="dlg-input" data-manual-agent placeholder="agent_xxx" value="${escapeHtml(current || "")}">
        </details>
        <div class="dlg-actions">
          <button type="button" class="secondary" data-act="cancel">Cancel</button>
          <button type="button" class="launch" data-act="confirm">Save agent</button>
        </div>
      </div>
    `;
    root.appendChild(overlay);

    const choices = Array.from(overlay.querySelectorAll("[data-agent-id]"));
    const manual = overlay.querySelector("[data-manual-agent]");
    const confirmBtn = overlay.querySelector('[data-act="confirm"]');
    const cancelBtn = overlay.querySelector('[data-act="cancel"]');

    function paintChoices() {
      for (const choice of choices) {
        const active = choice.dataset.agentId === selected;
        choice.classList.toggle("is-selected", active);
        choice.setAttribute("aria-pressed", active ? "true" : "false");
        const label = choice.querySelector("em");
        if (label) label.textContent = active ? "Selected" : "Choose";
      }
    }

    function close(value) {
      document.removeEventListener("keydown", onKey);
      overlay.remove();
      try { lastFocus && lastFocus.focus && lastFocus.focus(); } catch { /* ignore */ }
      resolve(value);
    }

    function onKey(event) {
      if (event.key === "Escape") {
        event.preventDefault();
        close(false);
      }
    }

    for (const choice of choices) {
      choice.addEventListener("click", () => {
        selected = choice.dataset.agentId || "";
        if (manual) manual.value = selected;
        paintChoices();
      });
    }
    if (manual) {
      manual.addEventListener("input", () => {
        selected = manual.value.trim();
        paintChoices();
      });
    }
    overlay.addEventListener("click", (event) => {
      if (event.target === overlay) close(false);
    });
    cancelBtn.addEventListener("click", () => close(false));
    confirmBtn.addEventListener("click", () => close(manual && manual.value.trim() ? manual.value.trim() : selected));
    document.addEventListener("keydown", onKey);
    (choices.find((choice) => choice.classList.contains("is-selected")) || choices[0] || confirmBtn).focus();
  });
}

async function generatePromptPlan(button) {
  const brief = currentBrief();
  if (!brief.description.trim()) {
    notify("Describe the campaign first so the AI can generate the call, SMS, and email flow.", { type: "error" });
    return null;
  }
  if (state.planGenerationPromise) {
    toast("Plan generation is already running...", "info");
    return state.planGenerationPromise;
  }
  const useAiPlanner = aiProviderReady();
  setPlanBusy(true, useAiPlanner ? "Generating AI plan" : "Generating plan");
  state.planGenerationPromise = (async () => {
    try {
      toast(useAiPlanner ? "Generating with AI planner..." : "Generating plan...", "info");
      const result = await api("/api/campaigns/preview", {
        method: "POST",
        body: JSON.stringify({ ...brief, mode: useAiPlanner ? "ai" : "fast" })
      });
      renderStatus(result.status);
      renderCampaign(result.campaign);
      const filled = await autoFillTouchMapFromPlan(result.status, button);
      await generateAllBranchPaths(null, { prompt: false });
      if (!filled) {
        toast("Plan generated, but auto-fill failed. Use AI fill or per-node generation.", "error");
      } else if (state.lastAutoFillUsedFallback) {
        toast("Plan generated with safe fallback copy where AI fill needed help. Review before launch.", "info");
      } else {
        toast("Plan generated. Review the Touch map, then launch.", "success");
      }
      return result.campaign;
    } catch (error) {
      notify(error.message, { type: "error" });
      toast("Plan failed to generate. Check provider setup and try again.", "error");
      return null;
    } finally {
      state.planGenerationPromise = null;
      setPlanBusy(false);
    }
  })();
  return state.planGenerationPromise;
}

function normalizeUiStep(step = {}) {
  return {
    channel: step.channel || "sms",
    title: step.title || "",
    when: step.when || "Branch follow-up",
    delayMinutes: Number.isFinite(Number(step.delayMinutes)) ? Number(step.delayMinutes) : 15,
    subject: step.subject || "",
    body: step.body || "",
    html: step.html || "",
    variants: Array.isArray(step.variants) ? step.variants : []
  };
}

async function loadSettings(options = {}) {
  const settings = await api("/api/settings", { skipAuthPrompt: Boolean(options.skipAuthPrompt) });
  applySettings(settings);
  await loadAiResponderStatus();
}

async function loadAiResponderStatus() {
  const root = $("#aiResponderStatus");
  if (!root) return;
  try {
    const status = await api("/api/ai-responder/status", { skipAuthPrompt: true });
    root.innerHTML = `
      <article class="integration-card">
        <strong>AI auto-responder</strong>
        <span class="chip ${status.enabled ? "chip-green" : ""}">${status.enabled ? "Active" : "Disabled"}</span>
        <p>${escapeHtml(status.note || "")}</p>
        <small>Turns per lead: ${escapeHtml(status.maxTurnsPerLead || 0)}</small>
      </article>
    `;
  } catch (error) {
    root.innerHTML = `<div class="recommendations-empty">Status unavailable: ${escapeHtml(error.message)}</div>`;
  }
}

async function loadAgents(options = {}) {
  const result = await api("/api/retell-agents", { skipAuthPrompt: Boolean(options.skipAuthPrompt) });
  const select = $("#retellAgent");
  if (!result.agents || !result.agents.length) {
    select.innerHTML = `<option value="">No published Retell agents found - calls are blocked until one is added</option>`;
    $("#agentWrap").classList.add("hidden");
    return;
  }
  const recommended = recommendedPromptAgent(result.agents);
  const generatedOption = recommended?.id ? `
    <option value="${escapeHtml(recommended.id)}">
      Generated from this prompt - ${escapeHtml(recommended.name || "Retell agent")} base
    </option>
  ` : "";
  const existingAgents = result.agents.filter((agent) => String(agent.id || "") !== String(recommended?.id || ""));
  select.innerHTML = generatedOption + `<option value="">Choose an existing Retell agent instead</option>` + existingAgents.map((agent) => (
    `<option value="${escapeHtml(agent.id)}">Use existing agent - ${escapeHtml(agent.name)} (${escapeHtml(agent.generatedPromptMode || agent.status)})</option>`
  )).join("");
  if (recommended?.id) select.value = recommended.id;
  $("#agentWrap").classList.add("hidden");
}

async function loadTemplates(options = {}) {
  try {
    const db = await api("/api/crm/raw", { skipAuthPrompt: Boolean(options.skipAuthPrompt) });
    const campaigns = Array.isArray(db.campaigns) ? db.campaigns : [];
    state.templates = campaigns.slice(0, 50);
    const select = $("#campaignTemplate");
    const current = select.value || "";
    select.innerHTML = `<option value="">Generate from prompt (recommended)</option>` + state.templates.map((c) => (
      `<option value="${escapeHtml(c.id)}">${escapeHtml(c.name || "Campaign")} (${escapeHtml(c.status || "saved")})</option>`
    )).join("");
    if (current) select.value = current;
  } catch {
    // Non-fatal: template picker is optional.
  }
}

async function loadCampaignTemplates() {
  const root = $("#campaignTemplatesGallery");
  if (!root) return;
  try {
    const result = await api("/api/campaign-templates", { skipAuthPrompt: true });
    state.campaignTemplates = Array.isArray(result.templates) ? result.templates : [];
  } catch {
    state.campaignTemplates = [];
  }
  renderCampaignTemplates();
}

function renderCampaignTemplates() {
  const root = $("#campaignTemplatesGallery");
  if (!root) return;
  root.innerHTML = state.campaignTemplates.length ? state.campaignTemplates.map((template) => `
    <article class="template-card">
      <div>
        <strong>${escapeHtml(template.name || "Template")}</strong>
        <p>${escapeHtml(template.description || template.summary || template.goal || "Reusable campaign structure")}</p>
        <div class="metric-row">
          <span class="chip">${escapeHtml((template.steps || []).length)} touches</span>
          ${template.sourceCampaignId ? `<span class="chip">Saved from campaign</span>` : ""}
        </div>
      </div>
      <div class="toolbar">
        <button class="secondary mini" type="button" data-template-use="${escapeHtml(template.id)}">Use</button>
        <button class="secondary mini danger-soft" type="button" data-template-delete="${escapeHtml(template.id)}">Delete</button>
      </div>
    </article>
  `).join("") : `<div class="empty-state compact-empty"><span>No saved templates yet. Save one from a campaign card.</span></div>`;
  root.querySelectorAll("[data-template-use]").forEach((button) => {
    button.addEventListener("click", () => instantiateCampaignTemplate(button.dataset.templateUse));
  });
  root.querySelectorAll("[data-template-delete]").forEach((button) => {
    button.addEventListener("click", async () => {
      const confirmed = await confirmAction("Delete this campaign template?", { title: "Delete template", confirmLabel: "Delete", danger: true });
      if (!confirmed) return;
      await api(`/api/campaign-templates/${encodeURIComponent(button.dataset.templateDelete)}`, { method: "DELETE", skipAuthPrompt: true });
      await loadCampaignTemplates();
      toast("Template deleted.", "success");
    });
  });
}

function promptGenerateFromUrl() {
  return new Promise((resolve) => {
    const root = ensureDialogRoot();
    const overlay = document.createElement("div");
    overlay.className = "dlg-overlay";
    const lastFocus = document.activeElement;
    overlay.innerHTML = `
      <div class="dlg-card" role="dialog" aria-modal="true" aria-labelledby="url-gen-title">
        <h3 id="url-gen-title" class="dlg-title">Generate campaign from URL</h3>
        <p class="dlg-message">Paste a product, landing page, or offer URL. You can type example.com/offer; Mastery will add https:// automatically.</p>
        <label class="dlg-label">URL</label>
        <input class="dlg-input" data-url-gen="url" placeholder="example.com/offer">
        <label class="dlg-label">Audience hint</label>
        <input class="dlg-input" data-url-gen="audience" value="${escapeHtml($("#audience")?.value || "")}" placeholder="Local business owners">
        <label class="dlg-label">Offer hint</label>
        <input class="dlg-input" data-url-gen="offer" value="${escapeHtml($("#offer")?.value || "")}" placeholder="15-minute strategy call">
        <div class="dlg-actions">
          <button type="button" class="secondary" data-act="cancel">Cancel</button>
          <button type="button" class="launch" data-act="confirm">Generate</button>
        </div>
      </div>
    `;
    root.appendChild(overlay);
    const urlInput = overlay.querySelector('[data-url-gen="url"]');
    const close = (value) => {
      document.removeEventListener("keydown", onKey);
      overlay.remove();
      try { lastFocus && lastFocus.focus && lastFocus.focus(); } catch { /* ignore */ }
      resolve(value);
    };
    function onKey(event) {
      if (event.key === "Escape") close(false);
    }
    overlay.querySelector('[data-act="cancel"]').addEventListener("click", () => close(false));
    overlay.querySelector('[data-act="confirm"]').addEventListener("click", () => close({
      url: overlay.querySelector('[data-url-gen="url"]').value,
      audience: overlay.querySelector('[data-url-gen="audience"]').value,
      offer: overlay.querySelector('[data-url-gen="offer"]').value
    }));
    overlay.addEventListener("click", (event) => { if (event.target === overlay) close(false); });
    document.addEventListener("keydown", onKey);
    urlInput.focus();
  });
}

function normalizeUrlForGeneration(value) {
  const raw = String(value || "").trim();
  if (!raw) return "";
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) return raw;
  return `https://${raw}`;
}

async function generateCampaignFromUrl(button) {
  const input = await promptGenerateFromUrl();
  if (!input) return;
  if (!String(input.url || "").trim()) {
    notify("Paste a URL first.", { type: "error" });
    return;
  }
  input.url = normalizeUrlForGeneration(input.url);
  const original = button.textContent;
  button.disabled = true;
  button.textContent = "Generating from URL";
  try {
    const result = await api("/api/campaigns/generate-from-url", {
      method: "POST",
      body: JSON.stringify(input),
      timeoutMs: 90000
    });
    $("#description").value = result.description || $("#description").value;
    $("#audience").value = result.audience || input.audience || $("#audience").value;
    $("#offer").value = result.offer || input.offer || $("#offer").value;
    renderCampaign(result.campaign || result);
    if (!state.branches.interested.length && !state.branches.declined.length) {
      await generateAllBranchPaths(null, { prompt: false });
    }
    toast("URL campaign generated. Review the Touch map before launch.", "success");
  } catch (error) {
    notify(error.message, { type: "error" });
  } finally {
    button.disabled = false;
    button.textContent = original;
  }
}

async function instantiateCampaignTemplate(templateId) {
  const result = await api(`/api/campaign-templates/${encodeURIComponent(templateId)}/instantiate`, {
    method: "POST",
    body: JSON.stringify({ audience: $("#audience").value, offer: $("#offer").value }),
    skipAuthPrompt: true
  });
  $("#description").value = result.description || "";
  $("#audience").value = result.audience || "";
  $("#offer").value = result.offer || "";
  if ($("#bookingUrl") && result.bookingUrl) $("#bookingUrl").value = result.bookingUrl;
  renderCampaign(result.campaign || result);
  state.planEditMode = true;
  $("#togglePlanEdit").textContent = "Done editing";
  renderTouchMap();
  showView("builder");
  toast("Template loaded. Add leads and launch when ready.", "success");
}

function applyTemplate(templateId) {
  const campaign = state.templates.find((c) => c.id === templateId);
  if (!campaign) return;
  renderCampaign(campaign);
  state.planEditMode = true;
  $("#togglePlanEdit").textContent = "Done editing";
}

// Real-time updates via Server-Sent Events. Refreshes the CRM whenever the
// server pushes a relevant event. Falls back silently if EventSource is
// unsupported or the connection drops (the browser auto-reconnects every 5s
// per the server's `retry:` directive).
let _sseSource = null;
let _sseRefreshTimer = null;
function connectLiveUpdates() {
  if (_sseSource || typeof EventSource === "undefined") return;
  try {
    _sseSource = new EventSource("/api/events");
  } catch { return; }
  const scheduleRefresh = () => {
    clearTimeout(_sseRefreshTimer);
    // Coalesce bursts (e.g. many queue ticks in a second) into one refresh.
    _sseRefreshTimer = setTimeout(() => {
      refreshCrm({ skipAuthPrompt: true }).catch(() => {});
    }, 400);
  };
  for (const eventName of ["reply.received", "callback.scheduled", "campaign.launched", "campaign.paused", "campaign.resumed", "campaign.auto_paused", "campaign.agent_updated", "queue.tick", "leads.imported"]) {
    _sseSource.addEventListener(eventName, (event) => {
      try {
        const payload = JSON.parse(event.data);
        if (eventName === "reply.received" && payload && payload.payload) {
          const intent = payload.payload.intent;
          if (intent === "interested") toast("Hot reply received", "success");
          else if (intent === "opt_out") toast("Lead opted out", "info");
        } else if (eventName === "callback.scheduled") {
          toast("Lead-requested callback scheduled", "success");
        } else if (eventName === "campaign.auto_paused") {
          toast("Campaign auto-paused for review", "info");
        }
      } catch { /* ignore */ }
      scheduleRefresh();
    });
  }
  _sseSource.onerror = () => { /* EventSource auto-reconnects */ };
}

async function boot() {
  initNav();
  initOnboarding();
  addLead();
  const health = await api("/api/health");
  renderStatus(health.status);
  await Promise.allSettled([
    refreshCrm({ skipAuthPrompt: true }),
    loadAgents({ skipAuthPrompt: true }),
    loadSettings({ skipAuthPrompt: true }),
    loadTemplates({ skipAuthPrompt: true }),
    loadSegments(),
    loadCampaignTemplates()
  ]);
  connectLiveUpdates();
  setLeadMode("bulk");
  showView("builder");
}

$("#addLead").addEventListener("click", () => addLead());
$("#addInterestedStep").addEventListener("click", () => addBranchStep("interested"));
$("#addDeclinedStep").addEventListener("click", () => addBranchStep("declined"));
$("#generateBranchesAi").addEventListener("click", (event) => generateAllBranchPaths(event.currentTarget, { prompt: false }));
$("#generateInterestedBranchAi").addEventListener("click", (event) => generateBranchPath("interested", event.currentTarget));
$("#generateDeclinedBranchAi").addEventListener("click", (event) => generateBranchPath("declined", event.currentTarget));
$("#leadModeBulk").addEventListener("click", () => setLeadMode("bulk"));
$("#leadModeSingle").addEventListener("click", () => setLeadMode("single"));
$("#refreshCrm").addEventListener("click", refreshCrm);
$("#refreshDnc").addEventListener("click", loadDnc);
$("#refreshRecommendations")?.addEventListener("click", () => renderRecommendations());
$("#refreshAiResponder").addEventListener("click", loadAiResponderStatus);
$("#refreshCampaignTemplates")?.addEventListener("click", loadCampaignTemplates);
$("#generateFromUrl")?.addEventListener("click", (event) => generateCampaignFromUrl(event.currentTarget));
$("#runAiResponderTest").addEventListener("click", async () => {
  const resultBox = $("#aiResponderTestResult");
  resultBox.textContent = "Running...";
  try {
    const leadId = resolveAiTestLeadId($("#aiTestLeadId").value);
    $("#aiTestLeadId").value = leadId;
    const result = await api("/api/ai-responder/test", {
      method: "POST",
      body: JSON.stringify({
        leadId,
        channel: $("#aiTestChannel").value,
        text: $("#aiTestText").value,
        subject: $("#aiTestSubject").value
      })
    });
    resultBox.textContent = JSON.stringify({
      classification: result.classification,
      action: result.aiAction && result.aiAction.action,
      message: result.aiAction && result.aiAction.message,
      reason: result.aiAction && result.aiAction.reason,
      branchEnqueued: result.branchEnqueued
    }, null, 2);
  } catch (error) {
    resultBox.textContent = error.message;
  }
});
$("#rescoreAll").addEventListener("click", (event) => rescoreEndpoint("/api/leads/rescore", event.currentTarget, "Lead scores refreshed."));
$("#aiScoreAll").addEventListener("click", (event) => rescoreEndpoint("/api/leads/ai-score-all", event.currentTarget, "AI lead scoring refreshed."));
$("#loadMoreActivity").addEventListener("click", async () => {
  try {
    await loadActivityPage(false);
  } catch (error) {
    notify(error.message, { type: "error" });
  }
});
$("#closeEditor").addEventListener("click", closeActivityEditor);
$("#closeLeadEditor").addEventListener("click", closeLeadEditor);
function currentLeadEditorPayload() {
  return {
    id: $("#leadEditorId").value,
    name: $("#leadEditorName").value.trim(),
    company: $("#leadEditorCompany").value.trim(),
    email: $("#leadEditorEmail").value.trim(),
    phone: $("#leadEditorPhone").value.trim(),
    stage: $("#leadEditorStage").value,
    score: $("#leadEditorScore").value,
    source: $("#leadEditorSource").value.trim(),
    owner: $("#leadEditorOwner").value.trim(),
    tags: $("#leadEditorTags").value,
    nextAction: $("#leadEditorNextAction").value.trim(),
    notes: $("#leadEditorNotes").value.trim()
  };
}

async function handleManualOptOut(button) {
  const leadId = $("#leadEditorId").value;
  if (!leadId) return;
  const confirmed = await confirmAction("Mark this lead as opted out and suppress queued SMS, email, and AI-call touches? This uses the same suppression path as an SMS STOP reply, but does not send a confirmation text.", { title: "Opt out lead?", confirmLabel: "Opt out", danger: true });
  if (!confirmed) return;
  const original = button.textContent;
  button.disabled = true;
  button.textContent = "Opting out...";
  try {
    const result = await api(`/api/leads/${encodeURIComponent(leadId)}/optout`, { method: "POST", timeoutMs: 90000 });
    await refreshCrm({ skipAuthPrompt: true });
    closeLeadEditor();
    toast(`Lead opted out. Suppressed ${result.pausedCount || 0} queued touches.`, "success");
  } catch (error) {
    notify(`${error.message} The manual opt-out should finish quickly; if this repeats, refresh CRM and check whether the lead shows DNC / Opted out.`, { title: "Opt-out did not finish", type: "error" });
  } finally {
    button.disabled = false;
    button.textContent = original;
  }
}
async function handleManualOptIn(button) {
  const leadId = button.dataset.optinLead;
  if (!leadId) return;
  const confirmed = await confirmAction("Only opt this lead back in if they gave permission to be contacted again. This removes them from suppression and requeues touches paused by the opt-out.", { title: "Opt lead back in?", confirmLabel: "Opt back in" });
  if (!confirmed) return;
  const original = button.textContent;
  button.disabled = true;
  button.textContent = "Opting in...";
  try {
    const result = await api(`/api/leads/${encodeURIComponent(leadId)}/optin`, { method: "POST", timeoutMs: 90000 });
    state.dnc = state.dnc.filter((lead) => lead.id !== leadId);
    renderDncList();
    await refreshCrm({ skipAuthPrompt: true });
    toast(`Lead opted back in. Requeued ${result.requeuedCount || 0} suppressed touches.`, "success");
  } catch (error) {
    notify(error.message, { title: "Opt-in failed", type: "error" });
  } finally {
    button.disabled = false;
    button.textContent = original;
  }
}
$("#scoreLeadAi").addEventListener("click", (event) => scoreLeadWithAi($("#leadEditorId").value, event.currentTarget));
async function handleCallLeadNow(button) {
  const lead = { ...(state.currentLeadDetail || {}), ...currentLeadEditorPayload() };
  if (!lead.id) return;
  if (!lead.phone) {
    notify("This lead needs a phone number before starting an AI call.", { type: "error" });
    return;
  }
  const retellAgentId = requireRetellAgentForLiveCalls();
  if (!retellAgentId) return;
  const confirmed = await confirmAction(`Start a live AI call to ${lead.name || lead.phone} now?`, { title: "Call lead now?", confirmLabel: "Start call", danger: true });
  if (!confirmed) return;
  const original = button.textContent;
  button.disabled = true;
  button.textContent = "Starting call...";
  try {
    const result = await api("/api/calls/start", {
      method: "POST",
      timeoutMs: 90000,
      body: JSON.stringify({
        leadId: lead.id,
        name: lead.name,
        company: lead.company,
        phone: lead.phone,
        email: lead.email,
        goal: lead.nextAction || "Start a helpful outbound AI discovery call.",
        script: lead.notes || "",
        retellAgentId
      })
    });
    if (result.activity && result.activity.status !== "started") {
      notify(result.activity.detail || "The call provider did not start the call. Check Retell setup and the lead phone number.", { title: "Call did not start", type: "error" });
      return;
    }
    await refreshCrm({ skipAuthPrompt: true });
    await openLeadEditor(lead.id);
    toast("AI call started for this lead.", "success");
  } catch (error) {
    notify(error.message, { title: "Call did not start", type: "error" });
  } finally {
    button.disabled = false;
    button.textContent = original;
  }
}
document.addEventListener("click", async (event) => {
  const button = event.target.closest("#manualOptOut, #callLeadNow, [data-optin-lead]");
  if (!button) return;
  event.preventDefault();
  event.stopPropagation();
  if (button.disabled) return;
  if (button.id === "manualOptOut") await handleManualOptOut(button);
  if (button.id === "callLeadNow") await handleCallLeadNow(button);
  if (button.dataset.optinLead) await handleManualOptIn(button);
});
$("#rewriteActivityTop").addEventListener("click", () => rewriteCurrentActivity($("#rewriteActivityTop")));
$("#addActivityVariant").addEventListener("click", () => {
  state.currentActivityVariants.push({
    subject: $("#editorSubject").value || "",
    body: $("#editorBody").value || "",
    html: $("#editorHtml").value || ""
  });
  const channel = ($("#editorChannel").textContent || "").split("/")[0].trim();
  renderActivityVariants(channel);
});
$("#toggleSettings").addEventListener("click", () => {
  const panel = $("#settingsForm");
  const collapsed = panel.classList.toggle("is-collapsed");
  $("#toggleSettings").textContent = collapsed ? "Expand" : "Collapse";
});
$("#clearLeads").addEventListener("click", () => {
  $("#leadList").innerHTML = "";
  addLead();
  $("#csvImportNote").textContent = "Lead intake cleared. Import a CSV or add leads manually.";
});

$("#loadFromCrm").addEventListener("click", async () => {
  try {
    const db = await api("/api/crm/raw");
    const leads = Array.isArray(db.leads) ? db.leads : [];
    // Keep this focused on sendable leads; suppressed/DNC records stay in the CRM.
    const active = leads.filter((l) => !["Won", "Lost"].includes(String(l.stage || "")) && !isSuppressedLead(l)).slice(0, 500);
    importLeads(active.map((l) => ({ name: l.name, company: l.company, email: l.email, phone: l.phone })));
    setLeadMode("bulk");
    const skipped = leads.filter(isSuppressedLead).length;
    toast(skipped ? `Loaded ${active.length} sendable CRM leads. Skipped ${skipped} opted-out/suppressed lead(s).` : `Loaded ${active.length} CRM leads.`, skipped ? "info" : "success");
  } catch (error) {
    notify(error.message, { type: "error" });
  }
});

$("#testSingle").addEventListener("click", async () => {
  setLeadMode("single");
  const leads = collectLeads();
  const lead = leads[0];
  if (!lead || !lead.phone) {
    notify("Add a phone number for the test lead first.", { type: "error" });
    return;
  }
  if (blockSuppressedLaunch([lead])) return;
  const retellAgentId = requireRetellAgentForLiveCalls();
  if (!retellAgentId) return;
  const confirmed = await confirmAction("Run the immediate call + SMS + email wave for this one lead now? (This is a live send.)", { title: "Send live test wave?", confirmLabel: "Send now", danger: true });
  if (!confirmed) return;
  const brief = currentBrief();
  const button = $("#testSingle");
  const original = button.textContent;
  button.disabled = true;
  button.textContent = "Testing";
  try {
    // Generate a plan if none exists, then use the first-wave steps (delayMinutes 0).
    if (state.lastPlanSignature !== briefSignature()) {
      const generated = await generatePromptPlan($("#previewCampaign"));
      if (!generated) return;
    }
    const firstWave = (state.planSteps || []).filter((s) => Number(s.delayMinutes || 0) === 0);
    const byChannel = (ch) => firstWave.find((s) => s.channel === ch);
    const call = byChannel("call");
    const sms = byChannel("sms");
    const email = byChannel("email");
    if (!call || !sms || !email) {
      notify("Your plan must include call, sms, and email in the immediate wave (delayMinutes 0).", { type: "error" });
      return;
    }

    // Launch a tiny "immediate wave only" campaign for a single lead (no drip sequence).
    await api("/api/campaigns", {
      method: "POST",
      body: JSON.stringify({
        description: brief.description,
        audience: brief.audience,
        offer: brief.offer,
        retellAgentId,
        campaign: state.lastCampaign ? { ...state.lastCampaign, steps: [call, sms, email].filter(Boolean) } : undefined,
        leads: [lead]
      })
    });
    await refreshCrm();
    toast("Immediate wave started for the test lead. Check Activity feed for provider IDs/status.", "success");
  } catch (error) {
    notify(error.message, { type: "error" });
  } finally {
    button.disabled = false;
    button.textContent = original;
  }
});

function downloadCsv(filename, text) {
  const blob = new Blob([text], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

$("#downloadCsvTemplate").addEventListener("click", () => {
  const template = [
    "name,company,email,phone",
    "Jane Smith,Acme Plumbing,jane@acme.com,+15555550100",
    "John Doe,Sunset Dental,,+15555550101"
  ].join("\n");
  downloadCsv("leads_template.csv", template);
});
$("#csvImport").addEventListener("change", async (event) => {
  const file = event.target.files && event.target.files[0];
  if (!file) return;
  try {
    const text = await file.text();
    const leads = rowsToLeads(parseCsv(text));
    if (!leads.length) {
      notify("No leads found. Use headers like name, company, email, phone.", { type: "error" });
      return;
    }
    importLeads(leads);
    try {
      const result = await api("/api/leads/import-csv", {
        method: "POST",
        headers: { "content-type": "text/csv" },
        body: text,
        skipAuthPrompt: true
      });
      const fuzzy = Number(result.fuzzyMerged || 0);
      const imported = Number(result.imported || leads.length);
      const mergePanel = $("#csvMergePanel");
      if (mergePanel) {
        mergePanel.classList.toggle("hidden", !fuzzy);
        mergePanel.innerHTML = fuzzy ? `
          <strong>${escapeHtml(fuzzy)} fuzzy-merged with existing CRM leads</strong>
          <p>Imported ${escapeHtml(imported)} rows. Exact row-to-lead pairs are handled server-side; refresh CRM to inspect the merged records.</p>
          <button class="secondary mini" type="button" data-jump-view="leads">Show leads</button>
        ` : "";
        mergePanel.querySelector("[data-jump-view]")?.addEventListener("click", () => showView("leads"));
      }
      toast(`Imported ${imported}${fuzzy ? ` - ${fuzzy} fuzzy-merged with existing leads.` : "."}`, fuzzy ? "info" : "success");
      await refreshCrm({ skipAuthPrompt: true });
    } catch (error) {
      toast(`CSV staged locally. CRM import failed: ${error.message}`, "error");
    }
  } catch (error) {
    notify(error.message, { type: "error" });
  } finally {
    event.target.value = "";
  }
});
$("#activityModal").addEventListener("click", (event) => {
  if (event.target.id === "activityModal") closeActivityEditor();
});
$("#leadModal").addEventListener("click", (event) => {
  if (event.target.id === "leadModal") closeLeadEditor();
});
$("#previewCampaign").addEventListener("click", async () => {
  await generatePromptPlan($("#previewCampaign"));
});

$("#jumpToPlan").addEventListener("click", () => {
  const el = document.getElementById("touchMap");
  if (!el) return;
  el.scrollIntoView({ behavior: "smooth", block: "start" });
});

async function launchLiveDrip(submitter) {
  if (state.planBusy || state.planGenerationPromise) {
    toast("Wait for the Touch map to finish generating before launching.", "info");
    return;
  }
  const button = submitter || $("#launchCampaign");
  const leads = collectLeads();
  if (!leads.length) {
    notify("Add at least one lead before launching.", { type: "error" });
    return;
  }
  if (!leads.some((lead) => lead.phone)) {
    notify("Add at least one phone number so the first AI call can run.", { type: "error" });
    return;
  }
  if (blockSuppressedLaunch(leads)) return;
  const retellAgentId = requireRetellAgentForLiveCalls();
  if (!retellAgentId) return;
  if (state.lastPlanSignature !== briefSignature()) {
    const generated = await generatePromptPlan($("#previewCampaign"));
    if (!generated) return;
  }
  if (!await ensureTouchMapReadyForLaunch(button)) return;
  const confirmed = await confirmAction("Launch this live drip now? This immediately starts the AI call, SMS, and email wave, then continues queued follow-ups.", { title: "Launch live drip?", confirmLabel: "Launch now", danger: true });
  if (!confirmed) return;

  const original = button ? button.innerHTML : "";
  if (button) {
    button.disabled = true;
    button.innerHTML = "<span>Launching...</span><small>Starting all-channel wave</small>";
  }
  try {
    const result = await api("/api/campaigns", {
      method: "POST",
      body: JSON.stringify({
        description: $("#description").value,
        audience: $("#audience").value,
        offer: $("#offer").value,
        retellAgentId,
        campaign: state.lastCampaign ? { ...state.lastCampaign, bookingUrl: $("#bookingUrl").value, steps: state.planSteps, branches: {
          interested: state.branches.interested.filter((step) => String(step.body || "").trim()),
          declined: state.branches.declined.filter((step) => String(step.body || "").trim())
        } } : undefined,
        leads
      })
    });
    renderStatus(result.status);
    renderCampaign(result.campaign, result.activities);
    await refreshCrm();
  } catch (error) {
    notify(error.message, { type: "error" });
  } finally {
    if (button) {
      button.disabled = false;
      button.innerHTML = original;
    }
  }
}

$("#togglePlanEdit").addEventListener("click", () => {
  state.planEditMode = !state.planEditMode;
  $("#togglePlanEdit").textContent = state.planEditMode ? "Done editing" : "Edit plan";
  renderTouchMap();
});

$("#addStep").addEventListener("click", () => {
  state.planSteps.push({
    channel: "sms",
    title: "New node",
    when: "Custom",
    delayMinutes: 60,
    subject: "",
    body: "",
    html: ""
  });
  renderTouchMap();
});

$("#aiGenerateAll").addEventListener("click", async () => {
  if (!state.planSteps.length) return;
  const confirmed = await confirmAction("AI fill will generate/rewrite content for every node in the Touch map. Continue?", { title: "AI fill all touches?", confirmLabel: "Continue" });
  if (!confirmed) return;
  const button = $("#aiGenerateAll");
  const original = button.textContent;
  button.disabled = true;
  try {
    for (let i = 0; i < state.planSteps.length; i += 1) {
      const step = state.planSteps[i];
      button.textContent = `AI fill (${i + 1}/${state.planSteps.length})`;
      const instruction = step.title
        ? `Write this ${step.channel.toUpperCase()} touch: ${step.title}. Timing: ${step.when}.`
        : `Write a strong ${step.channel.toUpperCase()} touch for this drip sequence. Timing: ${step.when}.`;
      await aiGenerateStep(i, button, instruction);
    }
  } finally {
    button.disabled = false;
    button.textContent = original;
  }
});

$("#settingsForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const button = event.submitter;
  const original = button.textContent;
  button.disabled = true;
  button.textContent = "Saving";
  const payload = {};
  for (const key of [
    "RESEND_API_KEY",
    "EMAIL_FROM",
    "ANTHROPIC_API_KEY",
    "TELNYX_API_KEY",
    "TELNYX_FROM_NUMBER",
    "TWILIO_ACCOUNT_SID",
    "TWILIO_AUTH_TOKEN",
    "TWILIO_FROM_NUMBER",
    "RETELL_API_KEY",
    "RETELL_FROM_NUMBER",
    "RETELL_AGENT_ID",
    "RETELL_WEBHOOK_SECRET",
    "SLACK_WEBHOOK_URL",
    "HUBSPOT_PRIVATE_APP_TOKEN",
    "CALENDAR_BOOKING_URL",
    "SENDGRID_INBOUND_SECRET",
    "TELNYX_INBOUND_SECRET",
    "CONVEX_URL",
    "CONVEX_DEPLOY_KEY"
  ]) {
    const input = document.getElementById(key) || (key === "CALENDAR_BOOKING_URL" ? document.getElementById("bookingUrl") : null);
    if (!input) continue;
    if (input.type === "password") {
      if (input.value.trim()) payload[key] = input.value.trim();
    } else {
      payload[key] = input.value.trim();
    }
  }
  try {
    const settings = await api("/api/settings", {
      method: "POST",
      body: JSON.stringify(payload)
    });
    applySettings(settings);
    await loadAgents();
    for (const key of ["RESEND_API_KEY", "ANTHROPIC_API_KEY", "TELNYX_API_KEY", "TWILIO_ACCOUNT_SID", "TWILIO_AUTH_TOKEN", "RETELL_API_KEY", "CONVEX_DEPLOY_KEY"]) {
      const input = document.getElementById(key);
      if (input) input.value = "";
    }
  } catch (error) {
    notify(error.message, { type: "error" });
  } finally {
    button.disabled = false;
    button.textContent = original;
  }
});

$("#rewriteActivity").addEventListener("click", async () => {
  await rewriteCurrentActivity($("#rewriteActivity"));
});

$("#activityEditor").addEventListener("submit", async (event) => {
  event.preventDefault();
  const id = $("#editorId").value;
  if (!id) return;
  const button = event.submitter;
  const original = button.innerHTML;
  button.disabled = true;
  button.innerHTML = "<span>Saving...</span><small>Updating touch</small>";
  try {
    const activity = await api(`/api/activities/${encodeURIComponent(id)}`, {
      method: "PUT",
      body: JSON.stringify({
        title: $("#editorTitle").value,
        scheduledFor: $("#editorScheduledFor").value,
        subject: $("#editorSubject").value,
        body: $("#editorBody").value,
        html: $("#editorHtml").value,
        variants: state.currentActivityVariants,
        requeue: true
      })
    });
    $("#editorNote").textContent = activity.detail || "Saved.";
    await refreshCrm();
    closeActivityEditor();
  } catch (error) {
    notify(error.message, { type: "error" });
  } finally {
    button.disabled = false;
    button.innerHTML = original;
  }
});

$("#leadEditor").addEventListener("submit", async (event) => {
  event.preventDefault();
  const id = $("#leadEditorId").value;
  if (!id) return;
  const button = event.submitter;
  const original = button.innerHTML;
  button.disabled = true;
  button.innerHTML = "<span>Saving...</span><small>Updating CRM</small>";
  try {
    await api(`/api/leads/${encodeURIComponent(id)}`, {
      method: "PUT",
      body: JSON.stringify({
        name: $("#leadEditorName").value,
        company: $("#leadEditorCompany").value,
        email: $("#leadEditorEmail").value,
        phone: $("#leadEditorPhone").value,
        stage: $("#leadEditorStage").value,
        score: $("#leadEditorScore").value,
        source: $("#leadEditorSource").value,
        owner: $("#leadEditorOwner").value,
        tags: $("#leadEditorTags").value,
        nextAction: $("#leadEditorNextAction").value,
        notes: $("#leadEditorNotes").value
      })
    });
    await refreshCrm();
    closeLeadEditor();
  } catch (error) {
    notify(error.message, { type: "error" });
  } finally {
    button.disabled = false;
    button.innerHTML = original;
  }
});

$("#campaignForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  await launchLiveDrip(event.submitter);
});

$("#launchCampaign").addEventListener("click", async () => {
  await launchLiveDrip($("#launchCampaign"));
});

$("#launchCampaignTop").addEventListener("click", async () => {
  await launchLiveDrip($("#launchCampaignTop"));
});

boot().catch((error) => {
  $("#providerStatus").innerHTML = `<span class="status-pill"><strong>Error</strong> ${error.message}</span>`;
});

for (const selector of ["#description", "#audience", "#offer"]) {
  $(selector).addEventListener("input", markPlanStale);
}

$("#campaignTemplate").addEventListener("change", () => {
  const id = $("#campaignTemplate").value;
  if (!id) {
    markPlanStale();
    return;
  }
  applyTemplate(id);
});

