# Drip Funnel Mastery

AI call command center for coordinated outbound campaigns. Drip Funnel Mastery lets an operator build one campaign brief, generate a multi-touch sequence, launch AI voice calls with SMS and email follow-up, then monitor replies, suppression, scoring, enrichment, and CRM activity from one dashboard.

The app is intentionally lightweight: vanilla Node HTTP server, static HTML/CSS/JS in `public/`, JSON-backed CRM state, and no frontend build step.

## What It Does

- Builds omni-channel drip campaigns from a plain-language brief.
- Coordinates email, SMS, and Retell AI phone-call touches.
- Opens directly to the Builder so campaign creation is the first workflow.
- Shows a CRM dashboard with leads, activities, score, stage, AI stage, and AI intent.
- Provides a Pipeline kanban, dense Leads table, Activity timeline, Settings view, and suppression list.
- Streams live updates through `/api/events` for replies, campaign launches, queue ticks, and lead imports.
- Supports AI recommendations, AI lead scoring, optional AI auto-responder behavior, and optional lead enrichment.
- Keeps modal/toast/prompt primitives in the frontend instead of native browser alerts.

## Local Setup

Requirements:

- Node.js `>=18.17`
- npm

Install dependencies:

```bash
npm install
```

Create local env:

```bash
copy .env.example .env
```

Start the app:

```bash
npm start
```

Open:

```text
http://localhost:4177/
```

The default screen is the Builder tab.

## Useful Commands

```bash
npm run lint
npm run check
npm run typecheck
npm test
```

`npm run check` syntax-checks the server and core source modules. `npm test` runs the Vitest suite.

## Environment Variables

Core:

- `PORT` - local server port, defaults to `4177`.
- `API_AUTH_TOKEN` - optional bearer-token protection for protected `/api/*` routes. Leave blank for public/tokenless mode.
- `HTTP_TIMEOUT_MS`, `MAX_JSON_BYTES`, `MAX_CSV_BYTES` - request safety limits.

AI:

- `ANTHROPIC_API_KEY` - enables live Claude campaign generation and AI features.
- `ANTHROPIC_MODEL` - Claude model name.
- `PERSONALIZE_ON_SEND=1` - rewrites touches through Claude before send.
- `AI_AUTORESPONDER=1` - enables multi-turn AI responses for unknown replies.
- `AI_MAX_TURNS_PER_LEAD` - caps AI responder turns per lead.
- `AI_LEAD_SCORING=1` - enables Claude-based qualitative lead scoring.

Email:

- `RESEND_API_KEY`
- `EMAIL_FROM`
- `SENDGRID_INBOUND_SECRET` - optional inbound email reply secret.

SMS:

- `TELNYX_API_KEY`
- `TELNYX_FROM_NUMBER`
- `TELNYX_INBOUND_SECRET`
- `TWILIO_ACCOUNT_SID`
- `TWILIO_AUTH_TOKEN`
- `TWILIO_FROM_NUMBER`

AI calls:

- `RETELL_API_KEY`
- `RETELL_FROM_NUMBER`
- `RETELL_AGENT_ID`
- `RETELL_WEBHOOK_SECRET`

CRM/enrichment/sync:

- `CLEARBIT_API_KEY` - optional enrichment for CSV imports.
- `CONVEX_URL`, `CONVEX_DEPLOY_KEY` - optional Convex CRM sync.
- `OUTBOX_WEBHOOK_URL`, `OUTBOX_WEBHOOK_SECRET` - optional outbound lead-event webhook.

Compliance:

- `OPTOUT_AUTORESPONSE=1`
- `OPTOUT_CONFIRMATION_TEXT`

## Main API Routes

- `GET /api/health` - provider status and app health.
- `GET /api/events` - Server-Sent Events stream.
- `GET /api/crm` - CRM campaigns, leads, and activities.
- `GET /api/analytics` - dashboard KPI data.
- `GET /api/dnc` - suppression list.
- `POST /api/campaigns/preview` - generate/review a Touch map without launching.
- `POST /api/campaigns` - launch a campaign.
- `GET /api/campaigns/:id/recommendations` - campaign warnings and AI advice.
- `POST /api/leads/import-csv` - import leads from CSV.
- `POST /api/leads/rescore` - refresh deterministic scores.
- `POST /api/leads/ai-score-all` - refresh AI lead labels for all leads.
- `POST /api/leads/:id/ai-score` - refresh one lead's AI score.
- `POST /api/leads/:id/optout` - manually suppress a lead.
- `POST /api/queue/process` - process queued activities.
- `POST /api/retell-webhook` - Retell call events.
- `POST /api/sms-webhook/twilio` and `POST /api/sms-webhook/telnyx` - inbound SMS replies.
- `POST /api/email-webhook/sendgrid` - inbound email replies.

## Frontend Notes

The frontend is plain browser JavaScript in `public/app.js`. Many handlers bind by element ID, so preserve existing IDs when changing markup.

Important IDs include:

- `campaignForm`
- `crmLeads`
- `activityFeed`
- `leadModal`
- `activityModal`
- `editorBody`
- `leadEditorName`

The navigation uses `data-view` buttons and `data-view-panel` sections. There is no router.

## Vercel

This app deploys as a Node server through `server.js` and `vercel.json`.

For production usefulness:

- Keep `API_AUTH_TOKEN` blank if the app should remain publicly usable for now.
- Set `ANTHROPIC_API_KEY` for live AI generation.
- Set `AI_AUTORESPONDER=1` to activate unknown-reply AI follow-up.
- Set `AI_LEAD_SCORING=1` for qualitative AI stage/intent labels.
- Set `CLEARBIT_API_KEY` to enrich CSV-imported leads.
- Add Retell, Resend, Telnyx, Twilio, and webhook secrets only for the providers you want live.

After deploying, verify:

```text
/
/api/health
```

Then run one Generate flow from the Builder tab.

## Testing Before Push

Run the full gate before opening or merging a PR:

```bash
npm run lint
npm run check
npm run typecheck
npm test
```

The current suite covers campaign generation, scheduling, reply classification, branching, scoring, enrichment, analytics, recommendations, SSE events, auth behavior, retries, and server routes.
