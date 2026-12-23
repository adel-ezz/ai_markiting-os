# User Guide

For people who use AI Marketing OS (Media Point) every day: owners, marketers, creatives,
analysts and viewers. Administrators should also read [ADMIN_GUIDE.md](ADMIN_GUIDE.md).

The interface is available in English and Arabic (right-to-left). Change it with **Language** at
the top of the page. Anything marked **Mock** uses synthetic data and is not real performance.

## 1. Signing in

- Sign in with the email and password from your invitation. Turn on two-factor authentication
  under **Account** (recommended; owners may require it).
- Forgotten password: **Forgot your password?** on the sign-in page sends a reset link by email.
- Sessions end after a period of inactivity. Sign out on shared computers.

## 2. Getting started with a new company

1. **Create company** on the start page. The **Workspace setup** wizard opens automatically:
   company profile → brand kit → first product → first audience. You can skip any step.
2. The **Setup checklist** (Workspace group) shows what is still missing, computed from your real
   settings. Steps marked _Required_ must be _Done_ before live campaigns; _Mock only_ never counts
   as done.
3. **Integration setup** walks through: AI provider → ad platform → spend limits → KPI targets.
   Each step shows the real settings page, so nothing is configured twice.

## 3. Roles

| Role              | Typical use                                       |
| ----------------- | ------------------------------------------------- |
| Owner             | Everything, including deleting the company        |
| Marketing manager | Everything except deleting the company            |
| Marketer          | Plans, content, campaigns; requests spend changes |
| Creative          | Copy, images, video, assets                       |
| Analyst           | Analytics, reports, media-buying analysis (read)  |
| Viewer            | Read-only                                         |

The server checks every action; hidden buttons are a convenience, not the security boundary.

## 4. Workspace: company memory

- **Company profile**, **Brand kit**, **Products & services**, **Audiences**: the facts every AI
  feature uses. The brand kit's banned terms and required disclaimers are checked on every output.
- **Assets**: upload images, video and documents (type and size are checked; optional virus scan).
- **Knowledge**: documents the AI may search. Search combines keywords and similarity; each company
  sees only its own documents.
- **AI assistant**: chat grounded in your company memory. It can only use tools your role allows.

## 5. Content

- **Copywriting**, **Image studio**, **Video studio**: generate drafts with the selected provider.
  With the mock provider, outputs are placeholders.
- **Creatives**: review, run quality control (brand, palette, text, size checks) and approve.
  Only approved creatives can be used in ads.
- **Design templates**, **Motion templates**: reusable layouts.

## 6. Advertising

- **Ad platforms**: connect Meta, TikTok, Snapchat or Google Ads accounts. A mock connection gives
  synthetic data; live platforms work only after your administrator has set up developer apps.
- **Campaigns**: plan campaigns, submit them for approval; they are created on the platform
  **paused** and activated only after approval and spend checks.
- **Spend controls**: committed budget limit, maximum daily budget, separate approver option, and
  the **emergency stop**, which blocks spending actions and pauses campaigns created here.
- **Approvals** (Administration): every spend change and every external publication needs a
  recorded human decision.

## 7. Insights and media buying

- **Analytics** and **Reports**: spend, impressions, clicks, results and costs per objective.
- **Media buying**: for each campaign, the right efficiency measure for its objective (cost per
  lead, cost per acquisition or ROAS, cost per install, cost per click, cost per view, CPM), health
  against your **KPI targets**, creative-fatigue signals, audience comparison (where the platform
  provides ad-set data) and budget-neutral reallocation proposals. **Request change** turns a
  proposal into an approval request; nothing changes until it is approved.
- **Recommendations**, **Playbook**, **Experiments**: rule-based suggestions and A/B tests.
- **AI advisor** and **Expertise notes**: advice grounded in your data and in the media-buying
  expertise your team records.
- **Intelligence**: recommendations judged by lead quality, sales, profit and ROAS (not CPL alone),
  each with its evidence, expected impact, confidence and risks. Founders and media buyers can
  import knowledge files (CSV, Excel, PDF; imported entries start disabled), **replay past campaign
  results** from a CSV/Excel export, give versioned **feedback** on each recommendation (agree,
  partly, disagree, with reasoning and a correction) and follow **Accuracy** month by month.
- **Operations**: the daily action plan from monitoring (anomalies, deterioration, creative
  fatigue), the change log and approval-gated rollback.
- **Notifications**: performance alerts from the daily check, approvals and mentions.

## 8. Sales & CRM

**Leads** collects leads from ad forms and your CRM; **Lead quality** shows which campaigns bring
leads that convert.

## 9. What "Mock", "Live" and "Ready" mean

| Label             | Meaning                                                                     |
| ----------------- | --------------------------------------------------------------------------- |
| Mock              | Simulated; no external service is contacted; data is synthetic              |
| Live (unverified) | A real adapter is configured but has not been verified against the platform |
| Ready             | All local checks pass (adapter, model, key, licence); not a live test       |

## 10. Getting help

See [TROUBLESHOOTING.md](TROUBLESHOOTING.md) or contact your administrator.
