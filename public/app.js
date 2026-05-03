const state = {
  leads: [],
  lastCampaign: null,
  lastPlanSignature: "",
  planSteps: [],
  planEditMode: false,
  templates: [],
  leadMode: "bulk",
  activityCursor: 0,
  activityNextCursor: 0,
  planGenerationPromise: null
};

const $ = (selector) => document.querySelector(selector);
const ADMIN_TOKEN_KEY = "dripFunnelAdminToken";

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

function badge(channel) {
  return `<span class="badge ${escapeHtml(channel)}">${escapeHtml(channel)}</span>`;
}

function renderStatus(status) {
  $("#providerStatus").innerHTML = Object.entries(status).map(([key, value]) => (
    `<span class="status-pill ${value.ready ? "live" : "blocked"}"><strong>${escapeHtml(key)}</strong><small>${escapeHtml(value.status)}</small></span>`
  )).join("");
}

function applySettings(settings) {
  renderStatus(settings.status);
  const ready = Object.entries(settings.status || {})
    .map(([key, value]) => `${key}: ${value.ready ? "live" : "needs setup"}`)
    .join(" / ");
  $("#settingsSummary").textContent = ready || "Provider status unavailable.";
  const values = settings.publicValues || {};
  for (const [key, value] of Object.entries(values)) {
    const input = document.getElementById(key);
    if (input) input.value = value || "";
  }
  const configured = settings.configured || {};
  for (const key of ["RESEND_API_KEY", "ANTHROPIC_API_KEY", "TELNYX_API_KEY", "TWILIO_ACCOUNT_SID", "TWILIO_AUTH_TOKEN", "RETELL_API_KEY", "CONVEX_DEPLOY_KEY"]) {
    const input = document.getElementById(key);
    if (input && configured[key]) input.placeholder = "Configured - leave blank to keep";
  }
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
  state.planSteps = (campaign.steps || []).map((step) => ({
    channel: step.channel,
    title: step.title,
    when: step.when,
    delayMinutes: Number.isFinite(Number(step.delayMinutes)) ? Number(step.delayMinutes) : 0,
    subject: step.subject || "",
    body: step.body || "",
    html: step.html || ""
  }));
  $("#campaignName").textContent = campaign.name;
  $("#campaignSummary").textContent = `${campaign.summary}${campaign.generatedBy ? ` Generated by ${campaign.generatedBy}.` : ""}`;
  renderTouchMap();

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
      <article class="touch touch-${escapeHtml(step.channel)}" data-step-index="${index}">
        ${badge(step.channel)}
        <div class="touch-body">
          <div class="touch-head">
            <h3>${escapeHtml(step.title)}</h3>
            <span>${Number(step.delayMinutes || 0) === 0 ? "Immediate" : `+${escapeHtml(step.delayMinutes)}m`}</span>
          </div>
          <p class="touch-time">${escapeHtml(step.when)}</p>
          ${step.channel === "email" && step.subject ? `<p class="touch-subject"><strong>Subject:</strong> ${escapeHtml(step.subject)}</p>` : ""}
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
    <article class="touch touch-${escapeHtml(step.channel)} is-editing" data-step-index="${index}">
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
      step.subject = result.step.subject || step.subject;
      step.html = result.step.html || step.html;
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
  if (!step) return;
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
    step.subject = result.step.subject || step.subject;
    step.html = result.step.html || step.html;
  }
}

async function autoFillTouchMapFromPlan(sourceStatus, button) {
  const aiReady = sourceStatus && sourceStatus.ai && sourceStatus.ai.ready;
  if (!aiReady) return;
  if (!state.planSteps.length) return;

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
      await aiFillStepNoPrompt(i, instruction);
      if ((i + 1) % 2 === 0 || i === maxSteps - 1) renderTouchMap();
    }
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

function activityMarkup(activity) {
  return `
    <article class="activity" data-activity-id="${escapeHtml(activity.id)}" tabindex="0" title="Edit touch">
      ${badge(activity.channel)}
      <div>
        <h3>${escapeHtml(activity.title)}</h3>
        <p>${lineBreaks(activity.detail || activity.body)}</p>
        <p class="activity-meta">${escapeHtml(activity.provider || "crm")}${activity.dueAt ? ` - due ${escapeHtml(activity.dueAt)}` : ""}</p>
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

function renderAnalytics(a) {
  const card = $("#analyticsCard");
  if (!card) return;
  const t = a.totals || {};
  const channelRow = ["email", "sms", "call"].map((ch) => {
    const b = (a.byChannel && a.byChannel[ch]) || {};
    return `<span title="${ch}">${ch}: ${b.delivered || 0}✓ / ${b.replied || 0}↩ / ${b.failed || 0}✗</span>`;
  }).join("");
  card.innerHTML = `
    <h3>Engagement</h3>
    <div class="metric-row">
      <span>${t.leads || 0} leads</span>
      <span>${t.replied || 0} replied (${Math.round((t.replyRate || 0) * 100)}%)</span>
      <span>${t.hotLeads || 0} hot</span>
      <span>${t.optedOut || 0} opted out (${Math.round((t.optOutRate || 0) * 100)}%)</span>
    </div>
    <div class="metric-row">${channelRow}</div>
  `;
}

function renderAnalyticsDashboard(a) {
  const card = $("#analyticsCard");
  if (!card) return;
  const t = a.totals || {};
  const channelRow = ["email", "sms", "call"].map((ch) => {
    const b = (a.byChannel && a.byChannel[ch]) || {};
    return `<span title="${ch}"><strong>${ch}</strong> ${b.delivered || 0} sent / ${b.replied || 0} replied / ${b.failed || 0} failed</span>`;
  }).join("");
  card.innerHTML = `
    <div class="analytics-head">
      <div>
        <p class="eyebrow">Engagement</p>
        <h3>Live pipeline pulse</h3>
      </div>
      <span>${Math.round((t.replyRate || 0) * 100)}% reply rate</span>
    </div>
    <div class="analytics-grid">
      <span class="metric"><strong>${t.leads || 0}</strong> leads</span>
      <span class="metric"><strong>${t.replied || 0}</strong> replied</span>
      <span class="metric"><strong>${t.hotLeads || 0}</strong> hot</span>
      <span class="metric"><strong>${t.optedOut || 0}</strong> opted out</span>
    </div>
    <div class="metric-row">${channelRow}</div>
  `;
}

async function loadAnalytics() {
  try {
    const data = await api("/api/analytics");
    renderAnalyticsDashboard(data);
  } catch { /* analytics is best-effort */ }
}

// ============================================================
// Leads view: search, filter chips, table, bulk actions, history.
// ============================================================

const leadsState = {
  all: [],            // every lead from /api/crm
  filtered: [],       // after search + filter
  selected: new Set(),
  searchTerm: "",
  activeFilter: "all"
};

function relativeTime(iso) {
  if (!iso) return "—";
  const t = new Date(iso).getTime();
  if (!Number.isFinite(t)) return "—";
  const delta = Date.now() - t;
  const min = Math.floor(delta / 60000);
  if (min < 1) return "just now";
  if (min < 60) return `${min}m ago`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h ago`;
  const d = Math.floor(hr / 24);
  if (d < 30) return `${d}d ago`;
  return new Date(iso).toLocaleDateString();
}

function leadStageChipClass(stage) {
  const s = String(stage || "").toLowerCase();
  if (s.includes("opted out") || s.includes("declined")) return "stage-chip stage-chip-red";
  if (s.includes("hot")) return "stage-chip stage-chip-orange";
  if (s.includes("won") || s.includes("engaged") || s.includes("qualified")) return "stage-chip stage-chip-green";
  if (s.includes("replied") || s.includes("captured")) return "stage-chip stage-chip-blue";
  if (s.includes("queued") || s.includes("sequence") || s.includes("call")) return "stage-chip stage-chip-indigo";
  return "stage-chip";
}

function aiStageChip(lead) {
  if (!lead.aiStage) return "";
  const s = String(lead.aiStage).toLowerCase();
  let cls = "ai-chip";
  if (s === "hot" || s === "ready") cls += " ai-chip-hot";
  else if (s === "warming") cls += " ai-chip-warm";
  else if (s === "cooling") cls += " ai-chip-cool";
  return `<span class="${cls}" title="${escapeHtml(lead.aiReason || "")}">${escapeHtml(lead.aiStage)}</span>`;
}

function aiIntentChip(lead) {
  if (!lead.aiIntent) return "";
  return `<span class="ai-chip ai-chip-intent" title="AI intent">${escapeHtml(lead.aiIntent)}</span>`;
}

function matchFilter(lead, filter) {
  switch (filter) {
    case "hot":
      return (lead.aiStage === "hot" || lead.aiStage === "ready" || lead.replySentiment === "interested" || (Number(lead.score) >= 70 && !lead.optedOut));
    case "replied":
      return Boolean(lead.repliedAt);
    case "needs-attention":
      // hot or replied, with no human follow-up in 24h
      if (lead.optedOut) return false;
      const hot = lead.aiStage === "hot" || lead.aiStage === "ready" || lead.replySentiment === "interested";
      if (!hot) return false;
      const ageMs = lead.lastTouch ? Date.now() - new Date(lead.lastTouch).getTime() : Infinity;
      return ageMs > 24 * 60 * 60 * 1000;
    case "optedout":
      return Boolean(lead.optedOut);
    case "all":
    default:
      return true;
  }
}

function matchSearch(lead, term) {
  if (!term) return true;
  const haystack = [
    lead.name, lead.email, lead.phone, lead.company, lead.notes,
    lead.title, lead.location, lead.industry, lead.aiStage, lead.aiIntent,
    ...(Array.isArray(lead.tags) ? lead.tags : []),
    ...(Array.isArray(lead.objections) ? lead.objections : []),
    ...(Array.isArray(lead.competitors) ? lead.competitors : [])
  ].map((v) => String(v || "").toLowerCase()).join(" ");
  return haystack.includes(term.toLowerCase());
}

function applyLeadFilters() {
  leadsState.filtered = leadsState.all.filter((lead) => (
    matchFilter(lead, leadsState.activeFilter) && matchSearch(lead, leadsState.searchTerm)
  ));
  renderLeadsTable();
}

function renderLeadsTable() {
  const body = $("#leadsTableBody");
  const empty = $("#leadsEmpty");
  const countEl = $("#leadsCount");
  if (!body) return;

  const leads = leadsState.filtered;
  countEl.textContent = `${leads.length} lead${leads.length === 1 ? "" : "s"}${leadsState.searchTerm || leadsState.activeFilter !== "all" ? " (filtered)" : ""}`;

  if (!leads.length) {
    body.innerHTML = "";
    empty.classList.remove("hidden");
    return;
  }
  empty.classList.add("hidden");

  body.innerHTML = leads.map((lead) => {
    const badges = leadBadges(lead);
    const chips = [aiStageChip(lead), aiIntentChip(lead)].filter(Boolean).join(" ");
    const checked = leadsState.selected.has(lead.id) ? "checked" : "";
    return `
      <tr class="${lead.optedOut ? "is-optedout" : ""}" data-lead-id="${escapeHtml(lead.id)}">
        <td class="leads-checkbox-col" onclick="event.stopPropagation()">
          <input type="checkbox" class="lead-select" data-lead-id="${escapeHtml(lead.id)}" ${checked}>
        </td>
        <td class="lead-cell-primary">
          <div class="lead-name">${escapeHtml(lead.name || "(no name)")}</div>
          <div class="lead-sub">
            ${escapeHtml(lead.company || "")}${lead.email ? ` &middot; ${escapeHtml(lead.email)}` : ""}${lead.phone ? ` &middot; ${escapeHtml(lead.phone)}` : ""}
          </div>
          ${badges ? `<div class="lead-badges">${badges}</div>` : ""}
        </td>
        <td><span class="${leadStageChipClass(lead.stage)}">${escapeHtml(lead.stage || "New")}</span></td>
        <td>${chips || '<span class="muted">&mdash;</span>'}</td>
        <td class="num">${escapeHtml(String(lead.score || 0))}</td>
        <td class="muted">${escapeHtml(relativeTime(lead.lastTouch))}</td>
        <td class="lead-cell-next">${escapeHtml(lead.nextAction || "—")}</td>
      </tr>
    `;
  }).join("");

  bindLeadRowClicks();
  bindLeadCheckboxes();
}

function bindLeadRowClicks() {
  document.querySelectorAll("#leadsTableBody tr[data-lead-id]").forEach((row) => {
    row.addEventListener("click", () => openLeadEditor(row.dataset.leadId));
    row.addEventListener("keydown", (e) => { if (e.key === "Enter") openLeadEditor(row.dataset.leadId); });
    row.tabIndex = 0;
  });
}

function bindLeadCheckboxes() {
  document.querySelectorAll(".lead-select").forEach((cb) => {
    cb.addEventListener("change", (e) => {
      const id = cb.dataset.leadId;
      if (cb.checked) leadsState.selected.add(id);
      else leadsState.selected.delete(id);
      updateBulkBar();
      e.stopPropagation();
    });
  });
}

function updateBulkBar() {
  const bar = $("#bulkBar");
  const count = leadsState.selected.size;
  $("#bulkCount").textContent = `${count} selected`;
  bar.classList.toggle("hidden", count === 0);
  const selectAll = $("#bulkSelectAll");
  if (selectAll) selectAll.checked = count > 0 && count === leadsState.filtered.length;
}

async function runBulkAction(action) {
  const ids = [...leadsState.selected];
  if (!ids.length) return;
  let value;
  let confirmMsg;
  switch (action) {
    case "tag":
      value = $("#bulkTagValue").value.trim();
      if (!value) { notify("Enter a tag name first.", { type: "error" }); return; }
      break;
    case "score":
      value = Number($("#bulkScoreValue").value);
      if (!Number.isFinite(value)) { notify("Enter a numeric score.", { type: "error" }); return; }
      break;
    case "optout":
      confirmMsg = `Opt out ${ids.length} lead${ids.length === 1 ? "" : "s"}? This suppresses all queued and future touches.`;
      if (!await confirmAction(confirmMsg, { title: "Opt out leads?", danger: true, confirmLabel: "Opt out" })) return;
      break;
    case "delete":
      confirmMsg = `Permanently delete ${ids.length} lead${ids.length === 1 ? "" : "s"}? Activities tied to deleted leads will be orphaned.`;
      if (!await confirmAction(confirmMsg, { title: "Delete leads?", danger: true, confirmLabel: "Delete" })) return;
      break;
  }
  try {
    const result = await api("/api/leads/bulk", {
      method: "POST",
      body: JSON.stringify({ leadIds: ids, action, value })
    });
    toast(`${action}: ${result.applied} applied, ${result.skipped} skipped`, "success");
    leadsState.selected.clear();
    await refreshCrm({ skipAuthPrompt: true });
  } catch (error) {
    notify(`Bulk action failed: ${error.message}`, { type: "error" });
  }
}

function bindLeadsToolbar() {
  const search = $("#leadSearch");
  if (search) {
    let t;
    search.addEventListener("input", () => {
      clearTimeout(t);
      t = setTimeout(() => {
        leadsState.searchTerm = search.value.trim();
        applyLeadFilters();
      }, 150);
    });
  }
  document.querySelectorAll("#leadsFilters .filter-chip").forEach((chip) => {
    chip.addEventListener("click", () => {
      document.querySelectorAll("#leadsFilters .filter-chip").forEach((c) => c.classList.remove("is-active"));
      chip.classList.add("is-active");
      leadsState.activeFilter = chip.dataset.filter;
      applyLeadFilters();
    });
  });
  const selectAll = $("#bulkSelectAll");
  if (selectAll) {
    selectAll.addEventListener("change", () => {
      if (selectAll.checked) leadsState.filtered.forEach((l) => leadsState.selected.add(l.id));
      else leadsState.selected.clear();
      renderLeadsTable();
      updateBulkBar();
    });
  }
  document.querySelectorAll("#bulkBar [data-bulk]").forEach((btn) => {
    btn.addEventListener("click", () => runBulkAction(btn.dataset.bulk));
  });
  const bulkClear = $("#bulkClear");
  if (bulkClear) bulkClear.addEventListener("click", () => {
    leadsState.selected.clear();
    renderLeadsTable();
    updateBulkBar();
  });
  const rescoreBtn = $("#rescoreAllAi");
  if (rescoreBtn) rescoreBtn.addEventListener("click", async () => {
    rescoreBtn.disabled = true;
    rescoreBtn.textContent = "Scoring...";
    try {
      const r = await api("/api/leads/ai-score-all", { method: "POST" });
      if (r.enabled) toast(`AI scored ${r.scored} leads`, "success");
      else notify("AI scoring is disabled. Set AI_LEAD_SCORING=1 + ANTHROPIC_API_KEY in env.", { type: "error" });
      await refreshCrm({ skipAuthPrompt: true });
    } catch (error) {
      notify(error.message, { type: "error" });
    } finally {
      rescoreBtn.disabled = false;
      rescoreBtn.textContent = "AI rescore all";
    }
  });
}

function renderCrm(db) {
  leadsState.all = db.leads || [];
  // Drop selections for leads no longer in the dataset.
  for (const id of [...leadsState.selected]) {
    if (!leadsState.all.some((l) => l.id === id)) leadsState.selected.delete(id);
  }
  applyLeadFilters();
  updateBulkBar();
  loadAnalytics();
  loadInbox();

  $("#activityFeed").innerHTML = (db.activities || []).slice(0, 40).map(activityMarkup).join("") || `<p>No activity yet.</p>`;
  bindActivityClicks();
}

// ============================================================
// Inbox: leads that need a human
// ============================================================
async function loadInbox() {
  try {
    const r = await api("/api/inbox", { skipAuthPrompt: true });
    renderInbox(r.items || []);
  } catch { /* best-effort */ }
}

function inboxKindMeta(kind) {
  switch (kind) {
    case "ai_handoff":   return { icon: "❓", label: "AI handoff",   color: "#7c3aed" };
    case "callback_due": return { icon: "📞", label: "Callback",     color: "#0e7490" };
    case "interested":   return { icon: "🔥", label: "Hot reply",    color: "#c2410c" };
    case "hot_aging":    return { icon: "⏳", label: "Hot aging",    color: "#a16207" };
    case "unanswered":   return { icon: "⌛", label: "Unanswered",   color: "#475569" };
    default:             return { icon: "•", label: kind || "Item",  color: "#64748b" };
  }
}

function renderInbox(items) {
  const list = $("#inboxList");
  const count = $("#inboxCount");
  if (!list || !count) return;
  count.textContent = items.length;
  if (!items.length) {
    list.innerHTML = `<div class="empty-state compact-empty"><strong>Inbox zero</strong><span>Nothing needs human attention right now.</span></div>`;
    return;
  }
  list.innerHTML = items.slice(0, 20).map((it) => {
    const meta = inboxKindMeta(it.kind);
    return `
      <div class="inbox-row" data-lead-id="${escapeHtml(it.leadId)}" tabindex="0" title="Open lead">
        <span class="inbox-kind" style="color:${meta.color};border-color:${meta.color}33;">${meta.icon} ${meta.label}</span>
        <div class="inbox-body">
          <div class="inbox-name">${escapeHtml(it.leadName || "(no name)")}${it.leadCompany ? ` · <span class="muted">${escapeHtml(it.leadCompany)}</span>` : ""}</div>
          <div class="inbox-reason">${escapeHtml(it.reason || "")}</div>
        </div>
        <span class="inbox-time muted">${escapeHtml(relativeTime(it.at))}</span>
      </div>
    `;
  }).join("");
  document.querySelectorAll("#inboxList .inbox-row[data-lead-id]").forEach((row) => {
    row.addEventListener("click", () => openLeadEditor(row.dataset.leadId));
    row.addEventListener("keydown", (e) => { if (e.key === "Enter") openLeadEditor(row.dataset.leadId); });
  });
}

// ============================================================
// Reply drafter modal
// ============================================================
const _drafterCtx = { leadId: null, channel: "sms", inbound: null };

async function openDrafter(leadId, channel) {
  _drafterCtx.leadId = leadId;
  _drafterCtx.channel = channel;
  // Find the most recent inbound from the lead's thread for context.
  // (Stays optional — Claude works with empty replyToText too.)
  let inbound = null;
  try {
    const t = await api(`/api/leads/${encodeURIComponent(leadId)}/thread`, { skipAuthPrompt: true });
    inbound = (t.thread || []).reverse().find((e) => e.direction === "lead") || null;
  } catch { /* ignore */ }
  _drafterCtx.inbound = inbound;
  $("#drafterTitle").textContent = `Draft ${channel.toUpperCase()} reply`;
  $("#drafterSubtitle").textContent = inbound ? `Replying to: "${(inbound.body || "").slice(0, 100)}…"` : "Drafting a fresh outbound message.";
  $("#drafterSubjectWrap").classList.toggle("hidden", channel !== "email");
  $("#drafterSubject").value = inbound && inbound.subject ? `Re: ${inbound.subject.replace(/^(re|fwd?):\s*/i, "")}` : "";
  $("#drafterBody").value = "";
  $("#drafterDrafts").innerHTML = `<div class="empty-state compact-empty"><strong>Generating drafts…</strong></div>`;
  $("#drafterModal").classList.remove("hidden");
  await loadDrafts();
}

async function loadDrafts() {
  try {
    const r = await api(`/api/leads/${encodeURIComponent(_drafterCtx.leadId)}/draft-reply`, {
      method: "POST",
      body: JSON.stringify({
        channel: _drafterCtx.channel,
        replyToText: _drafterCtx.inbound ? _drafterCtx.inbound.body : "",
        inboundSubject: _drafterCtx.inbound ? _drafterCtx.inbound.subject : ""
      })
    });
    if (!r.ok) {
      $("#drafterDrafts").innerHTML = `<div class="empty-state compact-empty"><strong>Couldn't draft</strong><span>${escapeHtml(r.reason || "No drafts returned.")}</span></div>`;
      return;
    }
    renderDrafts(r.drafts || []);
  } catch (error) {
    $("#drafterDrafts").innerHTML = `<div class="empty-state compact-empty"><strong>Drafter error</strong><span>${escapeHtml(error.message)}</span></div>`;
  }
}

function renderDrafts(drafts) {
  $("#drafterDrafts").innerHTML = drafts.map((d, i) => `
    <div class="drafter-draft" data-draft-idx="${i}">
      <div class="drafter-draft-head">
        <span class="drafter-angle">${escapeHtml(d.label)}</span>
        <button class="secondary mini" type="button" data-use-draft="${i}">Use this</button>
      </div>
      ${d.subject ? `<div class="drafter-draft-subject"><strong>Subject:</strong> ${escapeHtml(d.subject)}</div>` : ""}
      <div class="drafter-draft-body">${escapeHtml(d.body)}</div>
    </div>
  `).join("");
  document.querySelectorAll("[data-use-draft]").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const idx = Number(btn.dataset.useDraft);
      const d = drafts[idx];
      if (!d) return;
      $("#drafterBody").value = d.body || "";
      if (d.subject) $("#drafterSubject").value = d.subject;
    });
  });
}

function bindDrafter() {
  $("#drafterClose").addEventListener("click", () => $("#drafterModal").classList.add("hidden"));
  $("#drafterModal").addEventListener("click", (e) => {
    if (e.target.id === "drafterModal") $("#drafterModal").classList.add("hidden");
  });
  $("#drafterRegenerate").addEventListener("click", loadDrafts);
  $("#drafterSend").addEventListener("click", async () => {
    const body = $("#drafterBody").value.trim();
    if (!body) { notify("Type or pick a draft first.", { type: "error" }); return; }
    const sendBtn = $("#drafterSend");
    sendBtn.disabled = true;
    sendBtn.querySelector("span").textContent = "Sending…";
    try {
      const r = await api(`/api/leads/${encodeURIComponent(_drafterCtx.leadId)}/reply`, {
        method: "POST",
        body: JSON.stringify({
          channel: _drafterCtx.channel,
          body,
          subject: _drafterCtx.channel === "email" ? $("#drafterSubject").value.trim() : ""
        })
      });
      if (r.ok) {
        toast(`Reply sent (${r.status || "ok"})`, "success");
        $("#drafterModal").classList.add("hidden");
        await refreshCrm({ skipAuthPrompt: true });
        if (_activeLeadId) openLeadEditor(_activeLeadId);
      } else {
        notify("Send failed.", { type: "error" });
      }
    } catch (error) {
      notify(error.message, { type: "error" });
    } finally {
      sendBtn.disabled = false;
      sendBtn.querySelector("span").textContent = "Send reply";
    }
  });
  // From the lead modal History tab buttons.
  const sms = $("#leadDraftSms");
  if (sms) sms.addEventListener("click", () => { if (_activeLeadId) openDrafter(_activeLeadId, "sms"); });
  const em = $("#leadDraftEmail");
  if (em) em.addEventListener("click", () => { if (_activeLeadId) openDrafter(_activeLeadId, "email"); });
  // Inbox refresh button.
  const refreshBtn = $("#inboxRefresh");
  if (refreshBtn) refreshBtn.addEventListener("click", loadInbox);
}

// Backwards-compat shim. The legacy dashboard renderer wrote cards into
// the now-hidden #crmLeads sink, which broke the PR #31 leads table.
// Delegate to the live renderCrm so callers don't have to change.
function renderCrmDashboard(db) {
  return renderCrm(db);
}

function bindLeadClicks() {
  document.querySelectorAll("[data-lead-id]").forEach((item) => {
    item.addEventListener("click", () => openLeadEditor(item.dataset.leadId));
    item.addEventListener("keydown", (event) => {
      if (event.key === "Enter") openLeadEditor(item.dataset.leadId);
    });
  });
}

// ============================================================
// Lead detail modal: History (full thread + audio + AI summary), Facts
// (extracted from correspondence), Edit (existing form).
// ============================================================

let _activeLeadId = null;

async function openLeadEditor(leadId) {
  _activeLeadId = leadId;
  // Fetch the rich /thread payload (lead + chronological thread + facts).
  // Falls back to /api/leads/:id if /thread isn't available.
  let payload;
  try { payload = await api(`/api/leads/${encodeURIComponent(leadId)}/thread`, { skipAuthPrompt: true }); }
  catch {
    const lead = await api(`/api/leads/${encodeURIComponent(leadId)}`);
    payload = { lead, thread: [], facts: lead };
  }
  const lead = payload.lead || {};

  // Header chips: stage + AI labels + DNC badge
  $("#leadModalTitle").textContent = lead.name || "Lead";
  $("#leadModalSubtitle").textContent = lead.company ? `${lead.company}${lead.email ? ` · ${lead.email}` : ""}` : "CRM record";
  const headerChips = [
    `<span class="${leadStageChipClass(lead.stage)}">${escapeHtml(lead.stage || "New")}</span>`,
    lead.aiStage ? aiStageChip(lead) : "",
    lead.aiIntent ? aiIntentChip(lead) : "",
    lead.optedOut ? `<span class="badge badge-optout">DNC</span>` : ""
  ].filter(Boolean).join(" ");
  $("#leadModalChips").innerHTML = headerChips;
  $("#leadActionOptOut").style.display = lead.optedOut ? "none" : "";

  // Default tab: History (most useful when triaging a reply)
  setLeadTab("history");

  // Render history thread
  renderLeadThread(payload.thread || []);

  // Render facts panel
  renderLeadFacts(payload.facts || lead);

  // Edit form (existing)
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
  $("#leadModal").classList.remove("hidden");
}

function setLeadTab(name) {
  document.querySelectorAll(".lead-tab").forEach((t) => t.classList.toggle("is-active", t.dataset.leadtab === name));
  document.querySelectorAll(".lead-tab-panel").forEach((p) => p.classList.toggle("is-active", p.dataset.leadpanel === name));
}

function renderLeadThread(entries) {
  const container = $("#leadHistoryThread");
  if (!container) return;
  if (!entries.length) {
    container.innerHTML = `<div class="empty-state compact-empty"><strong>No history yet</strong><span>Activity will appear here as touches go out and replies come in.</span></div>`;
    return;
  }
  container.innerHTML = entries.map(threadEntryMarkup).join("");
}

function threadEntryMarkup(entry) {
  const dir = entry.direction || "system";
  const channel = entry.channel || "";
  const timeLabel = relativeTime(entry.at);

  // Call entries get a rich card with audio + transcript + summary.
  if (entry.channel === "call" && (entry.recordingUrl || entry.callSummary || entry.transcriptTurns)) {
    return callEntryMarkup(entry, timeLabel);
  }

  // System / log rows are subtle.
  if (dir === "system") {
    return `<div class="thread-row thread-system">
      <span class="thread-time">${escapeHtml(timeLabel)}</span>
      <span class="thread-icon">${threadIcon(entry)}</span>
      <span class="thread-text muted">${escapeHtml(entry.title || entry.detail || entry.body || "")}</span>
    </div>`;
  }

  // Standard SMS / email / call (no recording yet) bubble.
  return `<div class="thread-row thread-${dir}">
    <span class="thread-icon">${threadIcon(entry)}</span>
    <div class="thread-bubble">
      ${entry.subject ? `<div class="thread-subject">${escapeHtml(entry.subject)}</div>` : ""}
      <div class="thread-body">${lineBreaks((entry.body || entry.title || "").slice(0, 1200))}</div>
      <div class="thread-meta">
        <span class="muted">${escapeHtml(channel || entry.type || "")}${entry.status ? ` · ${escapeHtml(entry.status)}` : ""}</span>
        <span class="muted">${escapeHtml(timeLabel)}</span>
      </div>
    </div>
  </div>`;
}

function callEntryMarkup(entry, timeLabel) {
  const dur = entry.callDurationMs ? Math.round(entry.callDurationMs / 1000) : null;
  const sentimentChip = entry.userSentiment
    ? `<span class="ai-chip">${escapeHtml(entry.userSentiment)}</span>` : "";
  const vmChip = entry.inVoicemail
    ? `<span class="badge badge-warn">📭 voicemail</span>` : "";
  const successChip = entry.callSuccessful === true
    ? `<span class="badge badge-success">✓ successful</span>`
    : entry.callSuccessful === false
    ? `<span class="badge badge-fail">✗ unsuccessful</span>` : "";
  const audio = entry.recordingUrl
    ? `<audio controls preload="none" src="${escapeHtml(entry.recordingUrl)}" class="thread-audio"></audio>`
    : "";
  const turnsId = `turns_${entry.id}`;
  const turns = Array.isArray(entry.transcriptTurns) && entry.transcriptTurns.length
    ? `<details class="thread-transcript">
        <summary>Show transcript (${entry.transcriptTurns.length} turns)</summary>
        <div id="${escapeHtml(turnsId)}">
          ${entry.transcriptTurns.map((t) => (
            `<div class="turn turn-${escapeHtml((t.role || "").toLowerCase())}"><strong>${escapeHtml(t.role || "")}:</strong> ${escapeHtml(t.text || "")}</div>`
          )).join("")}
        </div>
      </details>` : "";
  return `<div class="thread-row thread-us">
    <span class="thread-icon">📞</span>
    <div class="thread-bubble call-card">
      <div class="thread-meta call-meta">
        <strong>Outbound call</strong>
        ${dur !== null ? `<span class="muted">· ${dur}s</span>` : ""}
        ${sentimentChip} ${vmChip} ${successChip}
        <span class="muted">· ${escapeHtml(timeLabel)}</span>
      </div>
      ${entry.callSummary ? `<div class="call-summary"><span class="muted">AI summary:</span> ${escapeHtml(entry.callSummary)}</div>` : ""}
      ${audio}
      ${turns}
      ${entry.disconnectionReason ? `<div class="muted small">Ended: ${escapeHtml(entry.disconnectionReason)}</div>` : ""}
    </div>
  </div>`;
}

function threadIcon(entry) {
  if (entry.type && entry.type.startsWith("ai_")) return "🤖";
  if (entry.type === "enrichment") return "🔍";
  if (entry.channel === "email") return "✉";
  if (entry.channel === "sms") return "💬";
  if (entry.channel === "call") return "📞";
  return "·";
}

function renderLeadFacts(facts) {
  const scalarsEl = $("#leadFactsScalars");
  const listsEl = $("#leadFactsLists");
  if (!scalarsEl || !listsEl) return;

  const scalarRows = [
    ["AI Stage", facts.aiStage],
    ["AI Intent", facts.aiIntent],
    ["AI Confidence", facts.aiConfidence ? `${Math.round(facts.aiConfidence * 100)}%` : ""],
    ["AI Reason", facts.aiReason],
    ["Title", facts.title],
    ["Company size", facts.companySize],
    ["Industry", facts.industry],
    ["Location", facts.location],
    ["Timezone", facts.timezone],
    ["Best time", facts.bestTime],
    ["Decision timeline", facts.decisionTimeline],
    ["Budget", facts.budget],
    ["Domain", facts.domain],
    ["LinkedIn", facts.linkedin ? `<a href="${escapeHtml(facts.linkedin)}" target="_blank" rel="noopener">${escapeHtml(facts.linkedin)}</a>` : ""],
    ["Replied at", facts.repliedAt ? relativeTime(facts.repliedAt) : ""],
    ["Reply sentiment", facts.replySentiment],
    ["Opted out at", facts.optedOutAt ? relativeTime(facts.optedOutAt) : ""]
  ].filter(([, v]) => v && String(v).trim());

  if (!scalarRows.length) {
    scalarsEl.innerHTML = `<div class="empty-state compact-empty"><strong>No facts learned yet</strong><span>Facts auto-extracted from inbound replies will appear here.</span></div>`;
  } else {
    scalarsEl.innerHTML = scalarRows.map(([k, v]) => (
      `<div class="fact-row"><div class="fact-key">${escapeHtml(k)}</div><div class="fact-value">${k === "LinkedIn" ? v : escapeHtml(String(v))}</div></div>`
    )).join("");
  }

  const listGroups = [
    ["Objections", facts.objections],
    ["Competitors", facts.competitors],
    ["Mentioned topics", facts.mentionedTopics],
    ["URLs", facts.mentionedUrls]
  ].filter(([, arr]) => Array.isArray(arr) && arr.length);

  listsEl.innerHTML = listGroups.map(([label, arr]) => `
    <div class="fact-list">
      <div class="fact-list-label">${escapeHtml(label)}</div>
      <div class="fact-chips">
        ${arr.map((v) => label === "URLs"
          ? `<a class="fact-chip" href="${escapeHtml(v)}" target="_blank" rel="noopener">${escapeHtml(v)}</a>`
          : `<span class="fact-chip">${escapeHtml(v)}</span>`
        ).join("")}
      </div>
    </div>
  `).join("");
}

function bindLeadModalTabs() {
  document.querySelectorAll(".lead-tab").forEach((t) => {
    t.addEventListener("click", () => setLeadTab(t.dataset.leadtab));
  });
  const optOutBtn = $("#leadActionOptOut");
  if (optOutBtn) optOutBtn.addEventListener("click", async () => {
    if (!_activeLeadId) return;
    if (!await confirmAction("Manually opt this lead out? All queued touches stop.", { title: "Opt out lead?", danger: true, confirmLabel: "Opt out" })) return;
    try {
      await api(`/api/leads/${encodeURIComponent(_activeLeadId)}/optout`, { method: "POST" });
      toast("Lead opted out", "success");
      await refreshCrm({ skipAuthPrompt: true });
      openLeadEditor(_activeLeadId);
    } catch (error) {
      notify(error.message, { type: "error" });
    }
  });
  const aiScoreBtn = $("#leadActionAiScore");
  if (aiScoreBtn) aiScoreBtn.addEventListener("click", async () => {
    if (!_activeLeadId) return;
    aiScoreBtn.disabled = true;
    aiScoreBtn.textContent = "Scoring...";
    try {
      const r = await api(`/api/leads/${encodeURIComponent(_activeLeadId)}/ai-score`, { method: "POST" });
      if (r.ok) toast(`AI scored: ${r.result.aiStage} / ${r.result.aiIntent}`, "success");
      else notify("AI scoring returned no result. Check AI_LEAD_SCORING + ANTHROPIC_API_KEY.", { type: "error" });
      await refreshCrm({ skipAuthPrompt: true });
      openLeadEditor(_activeLeadId);
    } catch (error) {
      notify(error.message, { type: "error" });
    } finally {
      aiScoreBtn.disabled = false;
      aiScoreBtn.textContent = "AI score";
    }
  });
  const enrichBtn = $("#leadActionEnrich");
  if (enrichBtn) enrichBtn.addEventListener("click", async () => {
    if (!_activeLeadId) return;
    enrichBtn.disabled = true;
    enrichBtn.textContent = "Searching web…";
    try {
      const r = await api(`/api/leads/${encodeURIComponent(_activeLeadId)}/enrich`, { method: "POST" });
      if (!r.enabled) notify("AI web enrichment disabled. Set AI_WEB_ENRICHMENT=1 + ANTHROPIC_API_KEY.", { type: "error" });
      else if (r.enriched) toast(`Enriched lead from web search`, "success");
      else toast("Web search returned no new info", "info");
      await refreshCrm({ skipAuthPrompt: true });
      openLeadEditor(_activeLeadId);
    } catch (error) {
      notify(error.message, { type: "error" });
    } finally {
      enrichBtn.disabled = false;
      enrichBtn.textContent = "Enrich";
    }
  });
}

function closeLeadEditor() {
  $("#leadModal").classList.add("hidden");
  _activeLeadId = null;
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

async function openActivityEditor(activityId) {
  const activity = await api(`/api/activities/${encodeURIComponent(activityId)}`);
  $("#editorId").value = activity.id;
  $("#editorChannel").textContent = `${activity.channel} / ${activity.status}`;
  $("#editorTitle").value = activity.title || "";
  $("#editorScheduledFor").value = activity.scheduledFor || "";
  $("#editorSubject").value = activity.subject || "";
  $("#editorBody").value = activity.body || "";
  $("#editorHtml").value = activity.html || "";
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
  loadTemplates({ skipAuthPrompt });
  loadActivityPage(true, { skipAuthPrompt });
}

function currentBrief() {
  return {
    description: $("#description").value,
    audience: $("#audience").value,
    offer: $("#offer").value
  };
}

function briefSignature() {
  const brief = currentBrief();
  return JSON.stringify({
    description: brief.description.trim(),
    audience: brief.audience.trim(),
    offer: brief.offer.trim()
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
  const original = button ? button.innerHTML : "";
  if (button) {
    button.disabled = true;
    button.classList.add("is-loading");
    button.setAttribute("aria-busy", "true");
    button.innerHTML = `<span class="btn-dots" aria-hidden="true"></span> Generating plan`;
  }
  state.planGenerationPromise = (async () => {
    try {
      toast("Generating plan...", "info");
      const result = await api("/api/campaigns/preview", {
        method: "POST",
        body: JSON.stringify(brief)
      });
      renderStatus(result.status);
      renderCampaign(result.campaign);
      const filled = await autoFillTouchMapFromPlan(result.status, button);
      if (!filled) {
        toast("Plan generated, but auto-fill failed. Use AI fill or per-node generation.", "error");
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
      if (button) {
        button.disabled = false;
        button.classList.remove("is-loading");
        button.removeAttribute("aria-busy");
        button.innerHTML = original;
      }
    }
  })();
  return state.planGenerationPromise;
}

async function loadSettings(options = {}) {
  const settings = await api("/api/settings", { skipAuthPrompt: Boolean(options.skipAuthPrompt) });
  applySettings(settings);
}

async function loadAgents(options = {}) {
  const result = await api("/api/retell-agents", { skipAuthPrompt: Boolean(options.skipAuthPrompt) });
  const select = $("#retellAgent");
  if (!result.agents || !result.agents.length) {
    select.innerHTML = `<option value="">No published Retell agents found</option>`;
    $("#agentWrap").classList.remove("hidden");
    return;
  }
  select.innerHTML = `<option value="">Use Retell phone-number default (recommended)</option>` + result.agents.map((agent) => (
    `<option value="${escapeHtml(agent.id)}">${escapeHtml(agent.name)} (${escapeHtml(agent.status)})</option>`
  )).join("");
  $("#agentWrap").classList.remove("hidden");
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
  for (const eventName of ["reply.received", "campaign.launched", "queue.tick", "leads.imported"]) {
    _sseSource.addEventListener(eventName, (event) => {
      try {
        const payload = JSON.parse(event.data);
        if (eventName === "reply.received" && payload && payload.payload) {
          const intent = payload.payload.intent;
          if (intent === "interested") toast("Hot reply received", "success");
          else if (intent === "opt_out") toast("Lead opted out", "info");
        }
      } catch { /* ignore */ }
      scheduleRefresh();
    });
  }
  _sseSource.onerror = () => { /* EventSource auto-reconnects */ };
}

async function boot() {
  addLead();
  bindLeadsToolbar();
  bindLeadModalTabs();
  bindDrafter();
  const health = await api("/api/health");
  renderStatus(health.status);
  await Promise.allSettled([
    refreshCrm({ skipAuthPrompt: true }),
    loadAgents({ skipAuthPrompt: true }),
    loadSettings({ skipAuthPrompt: true }),
    loadTemplates({ skipAuthPrompt: true })
  ]);
  connectLiveUpdates();
  setLeadMode("bulk");
}

$("#addLead").addEventListener("click", () => addLead());
$("#leadModeBulk").addEventListener("click", () => setLeadMode("bulk"));
$("#leadModeSingle").addEventListener("click", () => setLeadMode("single"));
$("#refreshCrm").addEventListener("click", refreshCrm);
$("#loadMoreActivity").addEventListener("click", async () => {
  try {
    await loadActivityPage(false);
  } catch (error) {
    notify(error.message, { type: "error" });
  }
});
$("#closeEditor").addEventListener("click", closeActivityEditor);
$("#closeLeadEditor").addEventListener("click", closeLeadEditor);
$("#rewriteActivityTop").addEventListener("click", () => rewriteCurrentActivity($("#rewriteActivityTop")));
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
    // Keep this focused on active leads; user can still edit after import.
    const active = leads.filter((l) => !["Won", "Lost"].includes(String(l.stage || ""))).slice(0, 500);
    importLeads(active.map((l) => ({ name: l.name, company: l.company, email: l.email, phone: l.phone })));
    setLeadMode("bulk");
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
        retellAgentId: $("#retellAgent").value,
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
  const leads = collectLeads();
  if (!leads.length) {
    notify("Add at least one lead before launching.", { type: "error" });
    return;
  }
  if (!leads.some((lead) => lead.phone)) {
    notify("Add at least one phone number so the first AI call can run.", { type: "error" });
    return;
  }
  if (state.lastPlanSignature !== briefSignature()) {
    const generated = await generatePromptPlan($("#previewCampaign"));
    if (!generated) return;
  }
  const confirmed = await confirmAction("Launch this live drip now? This immediately starts the AI call, SMS, and email wave, then continues queued follow-ups.", { title: "Launch live drip?", confirmLabel: "Launch now", danger: true });
  if (!confirmed) return;

  const button = submitter || $("#launchCampaign");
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
        retellAgentId: $("#retellAgent").value,
        campaign: state.lastCampaign ? { ...state.lastCampaign, steps: state.planSteps } : undefined,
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
    "CONVEX_URL",
    "CONVEX_DEPLOY_KEY"
  ]) {
    const input = document.getElementById(key);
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
