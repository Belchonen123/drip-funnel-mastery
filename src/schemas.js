// Zod schemas for inbound API payloads. Centralised here so each route is a
// one-liner: `validate(req, schemas.campaignCreate)` and you get a typed,
// trimmed, defaulted object back.

const { z } = require("zod");

const trimmedString = z.string().transform((s) => s.trim());
const optionalString = z.string().optional().transform((s) => (s ? s.trim() : ""));

// Empty string OR a valid email. Lots of CSV imports legitimately omit
// email, so we don't make it required - we just refuse "lol" before it
// flows into Resend and bounces 12 minutes later.
const optionalEmail = z.string()
  .optional()
  .transform((s) => (s ? s.trim() : ""))
  .refine((s) => !s || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s), { message: "must be a valid email address" });

// Empty OR a phone-shaped string (E.164-friendly: leading +, digits, spaces,
// parens, dashes, dots). Loose enough to accept what users actually paste,
// strict enough to catch "n/a" and other CSV junk.
const optionalPhone = z.string()
  .optional()
  .transform((s) => (s ? s.trim() : ""))
  .refine((s) => !s || /^\+?[\d().\s-]{7,20}$/.test(s), { message: "must look like a phone number" });

const stepSchema = z.object({
  channel: z.enum(["call", "sms", "email"]),
  title: optionalString,
  when: optionalString,
  delayMinutes: z.coerce.number().min(0).max(60 * 24 * 30),
  body: trimmedString.refine((s) => s.length > 0, "step.body is required"),
  subject: optionalString,
  html: optionalString,
  variants: z.array(z.object({
    subject: optionalString,
    body: optionalString,
    html: optionalString
  })).optional()
});

const leadInputSchema = z.object({
  id: z.string().optional(),
  name: optionalString,
  company: optionalString,
  email: optionalEmail,
  phone: optionalPhone,
  stage: optionalString,
  score: z.coerce.number().min(0).max(100).optional(),
  source: optionalString,
  owner: optionalString,
  tags: z.union([z.array(z.string()), z.string()]).optional(),
  notes: optionalString
});

const campaignCreateSchema = z.object({
  description: optionalString,
  audience: optionalString,
  offer: optionalString,
  retellAgentId: optionalString,
  campaign: z.object({
    name: optionalString,
    goal: optionalString,
    tone: optionalString,
    summary: optionalString,
    steps: z.array(stepSchema).min(3).max(60),
    branches: z.object({
      interested: z.array(stepSchema).max(20).optional(),
      declined: z.array(stepSchema).max(20).optional()
    }).optional()
  }).optional(),
  leads: z.array(leadInputSchema).min(1, "Add at least one lead before launching")
});

const callStartSchema = z.object({
  name: optionalString,
  company: optionalString,
  phone: trimmedString
    .refine((s) => s.length > 0, "phone is required")
    .refine((s) => /^\+?[\d().\s-]{7,20}$/.test(s), "must look like a phone number"),
  email: optionalEmail,
  goal: optionalString,
  script: optionalString,
  retellAgentId: optionalString
});

const leadUpdateSchema = z.object({
  name: optionalString,
  company: optionalString,
  email: optionalEmail,
  phone: optionalPhone,
  stage: optionalString,
  score: z.coerce.number().min(0).max(100).optional(),
  source: optionalString,
  owner: optionalString,
  tags: z.union([z.array(z.string()), z.string()]).optional(),
  nextAction: optionalString,
  notes: optionalString
});

const activityUpdateSchema = z.object({
  title: optionalString,
  scheduledFor: optionalString,
  body: optionalString,
  subject: optionalString,
  html: optionalString,
  requeue: z.boolean().optional()
});

const settingsSchema = z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()]).optional());

const previewSchema = z.object({
  description: optionalString,
  audience: optionalString,
  offer: optionalString,
  desiredSteps: z.coerce.number().min(3).max(60).optional(),
  mode: optionalString
});

const stepGenerateSchema = z.object({
  channel: z.enum(["call", "sms", "email"]),
  instruction: optionalString,
  description: optionalString,
  audience: optionalString,
  offer: optionalString
});

const rewriteSchema = z.object({}).passthrough();

function validate(schema, data) {
  const parsed = schema.safeParse(data);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const err = new Error(issue ? `${issue.path.join(".")}: ${issue.message}` : "Invalid request body");
    err.statusCode = 400;
    throw err;
  }
  return parsed.data;
}

module.exports = {
  validate,
  schemas: {
    campaignCreate: campaignCreateSchema,
    callStart: callStartSchema,
    leadUpdate: leadUpdateSchema,
    activityUpdate: activityUpdateSchema,
    settings: settingsSchema,
    preview: previewSchema,
    stepGenerate: stepGenerateSchema,
    rewrite: rewriteSchema
  }
};
