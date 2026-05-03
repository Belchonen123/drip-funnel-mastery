import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";

const step = v.object({
  channel: v.string(),
  title: v.string(),
  when: v.string(),
  delayMinutes: v.number(),
  body: v.string(),
  subject: v.optional(v.string()),
  html: v.optional(v.string()),
  variants: v.optional(v.array(v.object({
    subject: v.optional(v.string()),
    body: v.string(),
    html: v.optional(v.string())
  })))
});

const tenantScoped = {
  tenantId: v.optional(v.string())
};

export default defineSchema({
  tenants: defineTable({
    localId: v.string(),
    name: v.string(),
    createdAt: v.string(),
    updatedAt: v.string()
  }).index("by_localId", ["localId"]),

  users: defineTable({
    // Some legacy rows may be partially populated (ex: only `email`).
    // Keep these optional so schema deploys don't fail; upserts will backfill.
    localId: v.optional(v.string()),
    tenantId: v.optional(v.string()),
    email: v.string(),
    // Some operator/system users are created without a display name.
    name: v.optional(v.string()),
    role: v.optional(v.string()),
    createdAt: v.optional(v.string()),
    updatedAt: v.optional(v.string())
  })
    .index("by_localId", ["localId"])
    .index("by_tenant_email", ["tenantId", "email"]),

  leads: defineTable({
    ...tenantScoped,
    localId: v.string(),
    name: v.string(),
    company: v.string(),
    email: v.string(),
    phone: v.string(),
    stage: v.string(),
    score: v.number(),
    source: v.optional(v.string()),
    owner: v.optional(v.string()),
    tags: v.array(v.string()),
    nextAction: v.string(),
    notes: v.string(),
    lastTouch: v.optional(v.string()),
    aiStage: v.optional(v.string()),
    aiIntent: v.optional(v.string()),
    aiConfidence: v.optional(v.number()),
    aiReason: v.optional(v.string()),
    optedOut: v.optional(v.boolean()),
    optedOutAt: v.optional(v.string()),
    replySentiment: v.optional(v.string()),
    replyChannel: v.optional(v.string()),
    repliedAt: v.optional(v.string()),
    title: v.optional(v.string()),
    timezone: v.optional(v.string()),
    bestTime: v.optional(v.string()),
    decisionTimeline: v.optional(v.string()),
    budget: v.optional(v.string()),
    location: v.optional(v.string()),
    industry: v.optional(v.string()),
    companySize: v.optional(v.string()),
    linkedin: v.optional(v.string()),
    domain: v.optional(v.string()),
    enrichedAt: v.optional(v.string()),
    enrichedBy: v.optional(v.string()),
    lastEnrichmentAt: v.optional(v.string()),
    objections: v.optional(v.array(v.string())),
    competitors: v.optional(v.array(v.string())),
    mentionedTopics: v.optional(v.array(v.string())),
    mentionedUrls: v.optional(v.array(v.string())),
    importedAt: v.optional(v.string()),
    createdAt: v.optional(v.string()),
    updatedAt: v.string()
  })
    .index("by_localId", ["localId"])
    .index("by_tenant_local", ["tenantId", "localId"]),

  campaigns: defineTable({
    ...tenantScoped,
    localId: v.string(),
    name: v.string(),
    goal: v.string(),
    tone: v.string(),
    summary: v.string(),
    generatedBy: v.optional(v.string()),
    steps: v.optional(v.array(step)),
    branches: v.optional(v.object({
      interested: v.optional(v.array(step)),
      declined: v.optional(v.array(step))
    })),
    status: v.string(),
    pauseReason: v.optional(v.string()),
    pauseAlarms: v.optional(v.array(v.string())),
    description: v.string(),
    audience: v.string(),
    offer: v.string(),
    bookingUrl: v.optional(v.string()),
    voicemailMessage: v.optional(v.string()),
    retellAgentId: v.optional(v.string()),
    fromTemplateId: v.optional(v.string()),
    createdAt: v.string(),
    updatedAt: v.string()
  })
    .index("by_localId", ["localId"])
    .index("by_tenant_local", ["tenantId", "localId"]),

  activities: defineTable({
    ...tenantScoped,
    localId: v.string(),
    campaignId: v.optional(v.string()),
    leadId: v.optional(v.string()),
    channel: v.string(),
    title: v.string(),
    body: v.string(),
    subject: v.optional(v.string()),
    html: v.optional(v.string()),
    scheduledFor: v.string(),
    dueAt: v.optional(v.string()),
    status: v.string(),
    provider: v.string(),
    providerId: v.optional(v.string()),
    detail: v.string(),
    attempts: v.optional(v.number()),
    replyToActivityId: v.optional(v.string()),
    branch: v.optional(v.string()),
    variantIndex: v.optional(v.number()),
    agentUsed: v.optional(v.string()),
    agentSource: v.optional(v.string()),
    requestedAgentId: v.optional(v.string()),
    recordingUrl: v.optional(v.string()),
    callLogUrl: v.optional(v.string()),
    transcript: v.optional(v.string()),
    transcriptTurns: v.optional(v.any()),
    callSummary: v.optional(v.string()),
    userSentiment: v.optional(v.string()),
    callSuccessful: v.optional(v.boolean()),
    inVoicemail: v.optional(v.boolean()),
    callDurationMs: v.optional(v.number()),
    callStartedAt: v.optional(v.string()),
    callEndedAt: v.optional(v.string()),
    disconnectionReason: v.optional(v.string()),
    lastAttemptAt: v.optional(v.string()),
    lastSyncAt: v.optional(v.string()),
    createdAt: v.string(),
    updatedAt: v.string()
  })
    .index("by_localId", ["localId"])
    .index("by_tenant_local", ["tenantId", "localId"])
    .index("by_tenant_lead", ["tenantId", "leadId"]),

  segments: defineTable({
    ...tenantScoped,
    localId: v.string(),
    name: v.string(),
    description: v.optional(v.string()),
    query: v.any(),
    createdAt: v.string(),
    updatedAt: v.string()
  })
    .index("by_localId", ["localId"])
    .index("by_tenant_local", ["tenantId", "localId"]),

  campaignTemplates: defineTable({
    ...tenantScoped,
    localId: v.string(),
    name: v.string(),
    description: v.optional(v.string()),
    goal: v.optional(v.string()),
    tone: v.optional(v.string()),
    summary: v.optional(v.string()),
    audience: v.optional(v.string()),
    offer: v.optional(v.string()),
    steps: v.optional(v.array(step)),
    branches: v.optional(v.object({
      interested: v.optional(v.array(step)),
      declined: v.optional(v.array(step))
    })),
    bookingUrl: v.optional(v.string()),
    voicemailMessage: v.optional(v.string()),
    sourceCampaignId: v.optional(v.string()),
    createdAt: v.string(),
    updatedAt: v.string()
  })
    .index("by_localId", ["localId"])
    .index("by_tenant_local", ["tenantId", "localId"]),

  integrationConfigs: defineTable({
    ...tenantScoped,
    localId: v.string(),
    key: v.string(),
    label: v.string(),
    configured: v.boolean(),
    publicValue: v.optional(v.string()),
    updatedAt: v.string()
  })
    .index("by_localId", ["localId"])
    .index("by_tenant_key", ["tenantId", "key"])
});
