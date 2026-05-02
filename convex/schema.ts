import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";

export default defineSchema({
  leads: defineTable({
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
  }).index("by_localId", ["localId"]),

  campaigns: defineTable({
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
  }).index("by_localId", ["localId"]),

  activities: defineTable({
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
  }).index("by_localId", ["localId"])
});
