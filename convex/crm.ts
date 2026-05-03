import { mutation, query } from "./_generated/server";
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

const tenantArgs = {
  localId: v.string(),
  name: v.string(),
  createdAt: v.string(),
  updatedAt: v.string()
};

const userArgs = {
  localId: v.string(),
  tenantId: v.optional(v.string()),
  email: v.string(),
  name: v.optional(v.string()),
  role: v.string(),
  createdAt: v.string(),
  updatedAt: v.string()
};

const leadArgs = {
  tenantId: v.optional(v.string()),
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
};

const campaignArgs = {
  tenantId: v.optional(v.string()),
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
};

const activityArgs = {
  tenantId: v.optional(v.string()),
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
};

const segmentArgs = {
  tenantId: v.optional(v.string()),
  localId: v.string(),
  name: v.string(),
  description: v.optional(v.string()),
  query: v.any(),
  createdAt: v.string(),
  updatedAt: v.string()
};

const templateArgs = {
  tenantId: v.optional(v.string()),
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
};

const integrationArgs = {
  tenantId: v.optional(v.string()),
  localId: v.string(),
  key: v.string(),
  label: v.string(),
  configured: v.boolean(),
  publicValue: v.optional(v.string()),
  updatedAt: v.string()
};

async function upsertByTenantLocal(ctx: any, table: string, args: any) {
  let existing = null;
  if (args.tenantId) {
    existing = await ctx.db
      .query(table)
      .withIndex("by_tenant_local", (q: any) => q.eq("tenantId", args.tenantId).eq("localId", args.localId))
      .unique();
  }
  if (!existing) {
    existing = await ctx.db
      .query(table)
      .withIndex("by_localId", (q: any) => q.eq("localId", args.localId))
      .unique();
  }
  if (existing) {
    await ctx.db.patch(existing._id, args);
    return existing._id;
  }
  return await ctx.db.insert(table, args);
}

async function upsertByLocal(ctx: any, table: string, args: any) {
  const existing = await ctx.db
    .query(table)
    .withIndex("by_localId", (q: any) => q.eq("localId", args.localId))
    .unique();
  if (existing) {
    await ctx.db.patch(existing._id, args);
    return existing._id;
  }
  return await ctx.db.insert(table, args);
}

export const upsertTenant = mutation({
  args: tenantArgs,
  handler: async (ctx, args) => upsertByLocal(ctx, "tenants", args)
});

export const upsertUser = mutation({
  args: userArgs,
  handler: async (ctx, args) => {
    const safeName =
      typeof args.name === "string" && args.name.trim()
        ? args.name.trim()
        : undefined;
    return upsertByLocal(ctx, "users", {
      ...args,
      name: safeName
    });
  }
});

export const upsertLead = mutation({
  args: leadArgs,
  handler: async (ctx, args) => upsertByTenantLocal(ctx, "leads", args)
});

export const upsertCampaign = mutation({
  args: campaignArgs,
  handler: async (ctx, args) => upsertByTenantLocal(ctx, "campaigns", args)
});

export const upsertActivity = mutation({
  args: activityArgs,
  handler: async (ctx, args) => upsertByTenantLocal(ctx, "activities", args)
});

export const upsertSegment = mutation({
  args: segmentArgs,
  handler: async (ctx, args) => upsertByTenantLocal(ctx, "segments", args)
});

export const upsertCampaignTemplate = mutation({
  args: templateArgs,
  handler: async (ctx, args) => upsertByTenantLocal(ctx, "campaignTemplates", args)
});

export const upsertIntegrationConfig = mutation({
  args: integrationArgs,
  handler: async (ctx, args) => upsertByLocal(ctx, "integrationConfigs", args)
});

export const counts = query({
  args: { tenantId: v.optional(v.string()) },
  handler: async (ctx, args) => {
    const filterTenant = (doc: any) => !args.tenantId || !doc.tenantId || doc.tenantId === args.tenantId;
    const tenants = await ctx.db.query("tenants").collect();
    const users = await ctx.db.query("users").collect();
    const leads = await ctx.db.query("leads").collect();
    const campaigns = await ctx.db.query("campaigns").collect();
    const activities = await ctx.db.query("activities").collect();
    const segments = await ctx.db.query("segments").collect();
    const campaignTemplates = await ctx.db.query("campaignTemplates").collect();
    const integrationConfigs = await ctx.db.query("integrationConfigs").collect();
    return {
      tenants: tenants.length,
      users: users.filter(filterTenant).length,
      leads: leads.filter(filterTenant).length,
      campaigns: campaigns.filter(filterTenant).length,
      activities: activities.filter(filterTenant).length,
      segments: segments.filter(filterTenant).length,
      campaignTemplates: campaignTemplates.filter(filterTenant).length,
      integrationConfigs: integrationConfigs.filter(filterTenant).length
    };
  }
});

export const dump = query({
  args: { tenantId: v.optional(v.string()) },
  handler: async (ctx, args) => {
    const filterTenant = (doc: any) => !args.tenantId || !doc.tenantId || doc.tenantId === args.tenantId;
    const leads = (await ctx.db.query("leads").collect()).filter(filterTenant);
    const campaigns = (await ctx.db.query("campaigns").collect()).filter(filterTenant);
    const activities = (await ctx.db.query("activities").collect()).filter(filterTenant);
    const segments = (await ctx.db.query("segments").collect()).filter(filterTenant);
    const campaignTemplates = (await ctx.db.query("campaignTemplates").collect()).filter(filterTenant);
    const users = (await ctx.db.query("users").collect()).filter(filterTenant);
    const tenants = await ctx.db.query("tenants").collect();
    const integrationConfigs = (await ctx.db.query("integrationConfigs").collect()).filter(filterTenant);
    return { tenants, users, leads, campaigns, activities, segments, campaignTemplates, integrationConfigs };
  }
});
