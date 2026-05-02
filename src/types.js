// Centralized JSDoc typedefs. Pure documentation - this file emits nothing.
// Imported via /** @typedef {import('./types').X} X */ wherever useful.

/**
 * @typedef {"call" | "sms" | "email"} Channel
 */

/**
 * @typedef {"opt_out" | "interested" | "declined" | "unknown"} ReplyIntent
 */

/**
 * @typedef Variant
 * @property {string} [subject]
 * @property {string} [body]
 * @property {string} [html]
 */

/**
 * @typedef Step
 * @property {Channel} channel
 * @property {string} [title]
 * @property {string} [when]
 * @property {number} delayMinutes
 * @property {string} body
 * @property {string} [subject]
 * @property {string} [html]
 * @property {Variant[]} [variants]
 */

/**
 * @typedef Schedule
 * @property {string} timezone
 * @property {number} quietHoursStart  Hour 0..23 when the quiet window begins.
 * @property {number} quietHoursEnd    Hour 0..23 when the quiet window ends.
 * @property {number[]} daysOfWeek     0=Sun .. 6=Sat. Days NOT in the array are quiet.
 */

/**
 * @typedef Campaign
 * @property {string} id
 * @property {string} name
 * @property {string} [goal]
 * @property {string} [tone]
 * @property {string} [summary]
 * @property {string} [generatedBy]
 * @property {Step[]} steps
 * @property {string} [status]
 * @property {string} [description]
 * @property {string} [audience]
 * @property {string} [offer]
 * @property {string} [retellAgentId]
 * @property {string} createdAt
 * @property {string} [updatedAt]
 * @property {{ schedule?: Partial<Schedule> }} [scheduleConfig]
 * @property {Partial<Schedule>} [schedule]
 */

/**
 * @typedef Lead
 * @property {string} id
 * @property {string} name
 * @property {string} [company]
 * @property {string} [email]
 * @property {string} [phone]
 * @property {string} [stage]
 * @property {number} [score]
 * @property {string} [source]
 * @property {string} [owner]
 * @property {string[]} [tags]
 * @property {string} [nextAction]
 * @property {string} [notes]
 * @property {string} [lastTouch]
 * @property {string} [updatedAt]
 * @property {boolean} [optedOut]
 * @property {string} [optedOutAt]
 * @property {string} [repliedAt]
 * @property {ReplyIntent} [replySentiment]
 * @property {Channel | "manual"} [replyChannel]
 */

/**
 * @typedef Activity
 * @property {string} id
 * @property {string | null} [campaignId]
 * @property {string | null} [leadId]
 * @property {Channel | "manual"} channel
 * @property {string} title
 * @property {string} [body]
 * @property {string} [subject]
 * @property {string} [html]
 * @property {number | null} [variantIndex]
 * @property {string} [scheduledFor]
 * @property {string} [dueAt]
 * @property {string} status
 * @property {string} [provider]
 * @property {string | null} [providerId]
 * @property {string} [detail]
 * @property {number} [attempts]
 * @property {string} createdAt
 * @property {string} [updatedAt]
 * @property {string} [lastAttemptAt]
 * @property {string} [lastSyncAt]
 */

/**
 * @typedef Db
 * @property {Campaign[]} campaigns
 * @property {Lead[]} leads
 * @property {Activity[]} activities
 * @property {string} [createdAt]
 * @property {{ enabled: boolean, tenants?: number, users?: number, leads?: number, campaigns?: number, activities?: number, segments?: number, campaignTemplates?: number, integrationConfigs?: number, syncedAt?: string, error?: string }} [lastConvexSync]
 */

/**
 * @typedef Classification
 * @property {ReplyIntent} intent
 * @property {number} confidence
 * @property {string} reason
 */

/**
 * @typedef HttpJsonResult
 * @property {boolean} ok
 * @property {number} statusCode
 * @property {{ [key: string]: any, error?: string, raw?: string }} json
 */

/**
 * Build an Error tagged with a `statusCode` so the top-level handler can use
 * it as the HTTP response code.
 * @param {string} message
 * @param {number} statusCode
 * @returns {Error & { statusCode: number }}
 */
function httpError(message, statusCode) {
  /** @type {Error & { statusCode: number }} */
  const err = /** @type {any} */ (new Error(message));
  err.statusCode = statusCode;
  return err;
}

module.exports = { httpError };
