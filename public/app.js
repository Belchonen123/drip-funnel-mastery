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
    `<span class="status-pill ${value.ready ? "live" : "blocked"}"><strong>${escapeHtml(key)}</strong> ${escapeHtml(value.status)}</span>`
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
    $("#touchMap").innerHTML = "";
    return;
  }
  if (!state.planEditMode) {
    $("#touchMap").innerHTML = state.planSteps.map((step, index) => `
      <article class="touch" data-step-index="${index}">
        ${badge(step.channel)}
        <div>
          <h3>${escapeHtml(step.title)}</h3>
          <p><strong>${escapeHtml(step.when)}</strong></p>
          ${step.channel === "email" && step.subject ? `<p><strong>Subject:</strong> ${escapeHtml(step.subject)}</p>` : ""}
          <p>${lineBreaks(step.body)}</p>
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
    <article class="touch touch-meta" data-campaign-meta="true">
      <span class="badge crm">plan</span>
      <div>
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
    <article class="touch" data-step-index="${index}">
      ${badge(step.channel)}
      <div>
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
          <button class="secondary mini" type="button" data-action="remove">Remove</button>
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

function activityStatusClass(status) {
  if (["sent", "started", "ended", "received", "registered"].includes(status)) return "ok";
  if (["queued", "waiting_email", "paused_call_not_connected", "paused_optout", "paused_replied_interested", "paused_replied_declined"].includes(status)) return "warn";
  if (["failed", "failed_permanent", "blocked", "not_connected"].includes(status)) return "fail";
  return "";
}

function activityMarkup(activity) {
  const channel = activity.channel || "manual";
  const iconText = channel === "email" ? "@" : channel === "sms" ? "✉" : channel === "call" ? "☏" : "•";
  return `
    <div class="activity-row" data-activity-id="${escapeHtml(activity.id)}" tabindex="0" title="Edit touch">
      <div class="activity-icon ${escapeHtml(channel)}">${iconText}</div>
      <div>
        <div class="activity-title">${escapeHtml(activity.title || "")}</div>
        <div class="activity-detail">${lineBreaks((activity.detail || activity.body || "").slice(0, 200))}</div>
      </div>
      <div class="activity-status ${activityStatusClass(activity.status)}">${escapeHtml(activity.status || "")}</div>
    </div>
  `;
}

async function loadActivityPage(reset = false) {
  const limit = 40;
  if (reset) {
    state.activityCursor = 0;
    state.activityNextCursor = 0;
    $("#activityFeed").innerHTML = "";
  }
  const cursor = reset ? 0 : (state.activityNextCursor || 0);
  const result = await api(`/api/activities?limit=${limit}&cursor=${cursor}`);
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
  if (lead.replySentiment === "declined") badges.push(`<span class="badge badge-cold" title="Replied NO">NO</span>`);
  return badges.join("");
}

function stageChipClass(stage) {
  const s = String(stage || "").toLowerCase().replace(/[^a-z]/g, "");
  if (!s) return "chip-new";
  if (s.includes("optedout")) return "chip-optedout";
  if (s.includes("hot")) return "chip-hot";
  if (s.includes("declined")) return "chip-declined";
  if (s.includes("emailcaptured")) return "chip-emailcaptured";
  if (s.includes("engaged") || s.includes("qualified") || s.includes("won")) return "chip-engaged";
  if (s.includes("insequence") || s.includes("called")) return "chip-insequence";
  if (s.includes("queued")) return "chip-queued";
  return "chip-new";
}

function fmtPct(n) { return `${Math.round((n || 0) * 100)}%`; }

function renderKpiStrip(a) {
  const strip = $("#kpiStrip");
  if (!strip) return;
  const t = a.totals || {};
  const ch = a.byChannel || {};
  const totalDelivered = ["email", "sms", "call"].reduce((s, k) => s + ((ch[k] && ch[k].delivered) || 0), 0);
  strip.innerHTML = `
    <div class="kpi">
      <div class="kpi-label">Total leads</div>
      <div class="kpi-value">${t.leads || 0}</div>
      <div class="kpi-sub">${t.hotLeads || 0} hot</div>
    </div>
    <div class="kpi">
      <div class="kpi-label">Reply rate</div>
      <div class="kpi-value">${fmtPct(t.replyRate)}</div>
      <div class="kpi-sub">${t.replied || 0} replies</div>
    </div>
    <div class="kpi">
      <div class="kpi-label">Touches delivered</div>
      <div class="kpi-value">${totalDelivered}</div>
      <div class="kpi-sub">across email · sms · call</div>
    </div>
    <div class="kpi">
      <div class="kpi-label">Opt-out rate</div>
      <div class="kpi-value">${fmtPct(t.optOutRate)}</div>
      <div class="kpi-sub ${t.optedOut ? "down" : ""}">${t.optedOut || 0} suppressed</div>
    </div>
  `;
}

function renderAnalytics(a) {
  renderKpiStrip(a);
  const card = $("#analyticsCard");
  if (!card) return;
  const ch = a.byChannel || {};
  const row = (label, b) => `
    <tr>
      <td><strong>${escapeHtml(label)}</strong></td>
      <td class="num">${b.delivered || 0}</td>
      <td class="num">${b.replied || 0}</td>
      <td class="num">${b.paused || 0}</td>
      <td class="num">${b.failed || 0}</td>
    </tr>
  `;
  card.innerHTML = `
    <div class="section-title compact"><div><p class="eyebrow">Engagement</p><h2>By channel</h2></div></div>
    <div class="table-wrap" style="margin-top: var(--space-3);">
      <table class="data-table">
        <thead>
          <tr><th>Channel</th><th class="num">Delivered</th><th class="num">Replied</th><th class="num">Paused</th><th class="num">Failed</th></tr>
        </thead>
        <tbody>
          ${row("Email", ch.email || {})}
          ${row("SMS", ch.sms || {})}
          ${row("Call", ch.call || {})}
        </tbody>
      </table>
    </div>
  `;
}

async function loadAnalytics() {
  try {
    const data = await api("/api/analytics");
    renderAnalytics(data);
  } catch { /* analytics is best-effort */ }
}

function renderLeadsTable(leads) {
  const target = $("#crmLeads");
  if (!target) return;
  if (!leads.length) {
    target.innerHTML = `<div class="empty"><h3>No leads yet</h3><p>Import a CSV or launch a campaign to start your pipeline.</p></div>`;
    return;
  }
  target.innerHTML = `
    <table class="data-table">
      <thead>
        <tr>
          <th>Lead</th>
          <th>Stage</th>
          <th class="num">Score</th>
          <th>Next action</th>
          <th>Tags</th>
          <th></th>
        </tr>
      </thead>
      <tbody>
        ${leads.map((lead) => `
          <tr data-lead-id="${escapeHtml(lead.id)}" class="${lead.optedOut ? "is-optedout" : ""}" tabindex="0">
            <td>
              <div class="lead-name">${escapeHtml(lead.name || "(no name)")}</div>
              <div class="lead-sub">${escapeHtml(lead.company || "")}${lead.email ? ` · ${escapeHtml(lead.email)}` : ""}${lead.phone ? ` · ${escapeHtml(lead.phone)}` : ""}</div>
            </td>
            <td><span class="chip ${stageChipClass(lead.stage)}">${escapeHtml(lead.stage || "New")}</span></td>
            <td class="num">${escapeHtml(String(lead.score ?? 0))}</td>
            <td>${escapeHtml(lead.nextAction || "—")}</td>
            <td>${Array.isArray(lead.tags) && lead.tags.length ? lead.tags.slice(0, 3).map((t) => `<span class="chip">${escapeHtml(t)}</span>`).join(" ") : ""}</td>
            <td class="right">${leadBadges(lead)}</td>
          </tr>
        `).join("")}
      </tbody>
    </table>
  `;
}

const KANBAN_COLUMNS = [
  { key: "queued", label: "Queued", match: (s) => /queued|new/i.test(s) },
  { key: "insequence", label: "In sequence", match: (s) => /sequence|called|email captured/i.test(s) },
  { key: "replied", label: "Replied", match: (s) => /replied/i.test(s) },
  { key: "hot", label: "Hot", match: (s) => /hot/i.test(s) },
  { key: "engaged", label: "Engaged", match: (s) => /engaged|qualified|won/i.test(s) },
  { key: "optout", label: "Opted out", match: (s) => /opted out|declined|lost/i.test(s) }
];

function renderKanban(leads) {
  const target = $("#kanban");
  if (!target) return;
  const groups = KANBAN_COLUMNS.map((c) => ({ ...c, leads: [] }));
  const fallback = { key: "other", label: "Other", leads: [] };
  for (const lead of leads) {
    const stage = lead.stage || "New";
    const match = groups.find((g) => g.match(stage));
    (match || fallback).leads.push(lead);
  }
  if (fallback.leads.length) groups.push(fallback);
  target.innerHTML = groups.map((g) => `
    <div class="kanban-col">
      <div class="kanban-col-header">
        <span>${escapeHtml(g.label)}</span>
        <span class="count">${g.leads.length}</span>
      </div>
      ${g.leads.map((lead) => `
        <div class="kanban-card" data-lead-id="${escapeHtml(lead.id)}" tabindex="0">
          <div class="name">${escapeHtml(lead.name || "(no name)")} ${leadBadges(lead)}</div>
          <div class="company">${escapeHtml(lead.company || "")}</div>
          <div class="meta">
            <span>Score ${escapeHtml(String(lead.score ?? 0))}</span>
            ${lead.nextAction ? `<span>· ${escapeHtml(lead.nextAction)}</span>` : ""}
          </div>
        </div>
      `).join("")}
    </div>
  `).join("");
}

function renderCrm(db) {
  const leads = db.leads || [];
  renderLeadsTable(leads);
  renderKanban(leads);
  bindLeadClicks();
  loadAnalytics();

  const recent = (db.activities || []).slice(0, 40).map(activityMarkup).join("");
  const empty = `<div class="empty"><h3>No activity yet</h3><p>Send your first campaign to populate the feed.</p></div>`;
  const feed = $("#activityFeed");
  if (feed) feed.innerHTML = recent || empty;
  const dash = $("#dashboardActivity");
  if (dash) dash.innerHTML = (db.activities || []).slice(0, 8).map(activityMarkup).join("") || empty;
  bindActivityClicks();
}

// ----- Sidebar nav routing -----
const VIEW_TITLES = {
  dashboard: "Dashboard",
  leads: "Leads",
  pipeline: "Pipeline",
  builder: "Campaign builder",
  activity: "Activity feed",
  settings: "Settings"
};

function showView(viewName) {
  const target = VIEW_TITLES[viewName] ? viewName : "dashboard";
  document.querySelectorAll("[data-view]").forEach((el) => {
    if (el.tagName.toLowerCase() === "section") {
      el.classList.toggle("is-hidden", el.dataset.view !== target);
    }
  });
  document.querySelectorAll(".nav-item[data-view]").forEach((btn) => {
    btn.classList.toggle("is-active", btn.dataset.view === target);
  });
  const titleEl = document.getElementById("topbarTitle");
  if (titleEl) titleEl.textContent = VIEW_TITLES[target];
  if (target === "activity") loadActivityPage(true).catch(() => {});
}

function initNav() {
  document.querySelectorAll(".nav-item[data-view]").forEach((btn) => {
    btn.addEventListener("click", () => showView(btn.dataset.view));
  });
  document.querySelectorAll("[data-view-link]").forEach((btn) => {
    btn.addEventListener("click", () => showView(btn.dataset.viewLink));
  });
}

function bindLeadClicks() {
  document.querySelectorAll("[data-lead-id]").forEach((item) => {
    item.addEventListener("click", () => openLeadEditor(item.dataset.leadId));
    item.addEventListener("keydown", (event) => {
      if (event.key === "Enter") openLeadEditor(item.dataset.leadId);
    });
  });
}

async function openLeadEditor(leadId) {
  const lead = await api(`/api/leads/${encodeURIComponent(leadId)}`);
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
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const { timeoutMs: _timeoutMs, headers = {}, ...fetchOptions } = options;
  try {
    const response = await fetch(path, {
      ...fetchOptions,
      headers: { "content-type": "application/json", ...headers },
      signal: fetchOptions.signal || controller.signal
    });
    const text = await response.text();
    const json = text ? JSON.parse(text) : {};
    if (!response.ok) throw new Error(json.error || "Request failed.");
    return json;
  } catch (error) {
    if (error.name === "AbortError") throw new Error("Request timed out. Please try again.");
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

async function refreshCrm() {
  const db = await api("/api/crm");
  renderCrm(db);
  loadTemplates();
  loadActivityPage(true);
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
          <input id="${inputId}" class="dlg-input" type="text" value="${escapeHtml(input.defaultValue || "")}" placeholder="${escapeHtml(input.placeholder || "")}" />` : ""}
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

async function loadSettings() {
  const settings = await api("/api/settings");
  applySettings(settings);
}

async function loadAgents() {
  const result = await api("/api/retell-agents");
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

async function loadTemplates() {
  try {
    const db = await api("/api/crm/raw");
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

async function boot() {
  initNav();
  showView("dashboard");
  addLead();
  const health = await api("/api/health");
  renderStatus(health.status);
  await Promise.allSettled([refreshCrm(), loadAgents(), loadSettings(), loadTemplates()]);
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
if ($("#toggleSettings")) {
  $("#toggleSettings").addEventListener("click", () => {
    const panel = $("#settingsForm");
    const collapsed = panel.classList.toggle("is-collapsed");
    $("#toggleSettings").textContent = collapsed ? "Expand" : "Collapse";
  });
}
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
