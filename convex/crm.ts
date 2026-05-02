import { mutation, query } from "./_generated/server";
import { v } from "convex/values";

const leadArgs = {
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
  updatedAt: v.string()
};

const campaignArgs = {
  localId: v.string(),
  name: v.string(),
  goal: v.string(),
  tone: v.string(),
  summary: v.string(),
  generatedBy: v.optional(v.string()),
  steps: v.optional(v.array(v.object({
    channel: v.string(),
    title: v.string(),
    when: v.string(),
    delayMinutes: v.number(),
    body: v.string(),
    subject: v.optional(v.string()),
    html: v.optional(v.string())
  }))),
  status: v.string(),
  description: v.string(),
  audience: v.string(),
  offer: v.string(),
  retellAgentId: v.optional(v.string()),
  createdAt: v.string(),
  updatedAt: v.string()
};

const activityArgs = {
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
  createdAt: v.string(),
  updatedAt: v.string()
};

export const upsertLead = mutation({
  args: leadArgs,
  handler: async (ctx, args) => {
    const existing = await ctx.db
      .query("leads")
      .withIndex("by_localId", (q) => q.eq("localId", args.localId))
      .unique();
    if (existing) {
      await ctx.db.patch(existing._id, args);
      return existing._id;
    }
    return await ctx.db.insert("leads", args);
  }
});

export const upsertCampaign = mutation({
  args: campaignArgs,
  handler: async (ctx, args) => {
    const existing = await ctx.db
      .query("campaigns")
      .withIndex("by_localId", (q) => q.eq("localId", args.localId))
      .unique();
    if (existing) {
      await ctx.db.patch(existing._id, args);
      return existing._id;
    }
    return await ctx.db.insert("campaigns", args);
  }
});

export const upsertActivity = mutation({
  args: activityArgs,
  handler: async (ctx, args) => {
    const existing = await ctx.db
      .query("activities")
      .withIndex("by_localId", (q) => q.eq("localId", args.localId))
      .unique();
    if (existing) {
      await ctx.db.patch(existing._id, args);
      return existing._id;
    }
    return await ctx.db.insert("activities", args);
  }
});

export const counts = query({
  args: {},
  handler: async (ctx) => {
    const leads = await ctx.db.query("leads").collect();
    const campaigns = await ctx.db.query("campaigns").collect();
    const activities = await ctx.db.query("activities").collect();
    return {
      leads: leads.length,
      campaigns: campaigns.length,
      activities: activities.length
    };
  }
});

export const dump = query({
  args: {},
  handler: async (ctx) => {
    const leads = await ctx.db.query("leads").collect();
    const campaigns = await ctx.db.query("campaigns").collect();
    const activities = await ctx.db.query("activities").collect();
    return { leads, campaigns, activities };
  }
});
