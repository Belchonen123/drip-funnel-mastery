// Outbound webhook delivery for lead/campaign events.
//
// Configure a single subscriber via OUTBOX_WEBHOOK_URL. Optionally sign
// payloads with HMAC-SHA256 by setting OUTBOX_WEBHOOK_SECRET. Failures are
// swallowed (logged only) so an outbox issue can never block CRM writes.

const crypto = require("node:crypto");
const { httpJson } = require("./providerClients");

async function emitEvent(eventName, payload) {
  const url = String(process.env.OUTBOX_WEBHOOK_URL || "").trim();
  if (!url) return { delivered: false, reason: "no subscriber" };
  const body = JSON.stringify({
    event: eventName,
    occurredAt: new Date().toISOString(),
    payload
  });
  const headers = { "content-type": "application/json", "x-event": eventName };
  const secret = String(process.env.OUTBOX_WEBHOOK_SECRET || "").trim();
  if (secret) {
    headers["x-signature"] = "sha256=" + crypto.createHmac("sha256", secret).update(body).digest("hex");
  }
  try {
    const result = await httpJson(url, { method: "POST", headers, body, timeoutMs: 5000 });
    return { delivered: result.ok, statusCode: result.statusCode };
  } catch (error) {
    console.error("outbox emit failed", eventName, error.message);
    return { delivered: false, error: error.message };
  }
}

module.exports = { emitEvent };
