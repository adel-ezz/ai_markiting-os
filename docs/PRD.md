# Product Requirements Document (PRD)

## 1. Problem

Marketing teams juggle research, brand rules, creative production, multiple ad platforms, CRM data
and reporting across disconnected tools. Agencies serving many companies multiply this cost and risk
mixing client data. AI tools help with fragments but lack company memory, brand enforcement,
financial controls and objective-aware performance evaluation.

## 2. Product

AI Marketing OS: one system that manages the full marketing lifecycle per company, with AI assistance
under strict human control, and learns from approved feedback and historical performance.

## 3. Users & roles

| Persona                 | Role (RBAC)         | Goals                                                     |
| ----------------------- | ------------------- | --------------------------------------------------------- |
| Platform operator       | `platform_admin`    | Install, license, manage tenants, monitor health          |
| Business owner          | `company_owner`     | Approve budgets, see ROI, control autonomy & spend limits |
| Marketing manager       | `marketing_manager` | Plan strategy, approve campaigns/creatives, manage team   |
| Marketer / media buyer  | `marketer`          | Build & run campaigns, analyse performance                |
| Designer / video editor | `creative`          | Produce and revise creatives within brand rules           |
| Analyst                 | `analyst`           | Reports, attribution, lead-quality analysis               |
| Stakeholder             | `viewer`            | Read-only dashboards and reports                          |

## 4. Capabilities (epics)

1. Company onboarding & independent company memory.
2. Brand identity analysis & enforcement (voice, visual identity, do/don't rules).
3. Digital asset management (secure upload, tagging, versioning, rights).
4. Market, competitor, audience & trend research.
5. Strategy & campaign planning by objective.
6. Content & copywriting (multilingual, Arabic first-class).
7. AI image generation & graphic design.
8. Video generation, editing, motion graphics, subtitles.
9. Creative quality control & approval workflow.
10. Ad platform integrations: Meta (Facebook/Instagram), TikTok, Snapchat.
11. Campaign creation, management, monitoring & optimization.
12. Objective-aware performance analytics.
13. CRM, lead quality, sales, revenue & conversion analysis.
14. Conversational interface for marketing employees.
15. Continuous learning from history & approved feedback.
16. Controlled autonomous execution (configurable autonomy levels).
17. Reporting & business intelligence.

## 5. Objective-aware evaluation (core principle)

| Objective           | Primary KPIs                                               | Secondary KPIs                                                 |
| ------------------- | ---------------------------------------------------------- | -------------------------------------------------------------- |
| Awareness           | Reach, CPM, estimated ad recall lift                       | Frequency, brand search lift                                   |
| Reach               | Unique reach, cost per 1,000 reached                       | Frequency cap adherence                                        |
| Traffic             | Landing page views, CPC, CTR                               | Bounce rate, session depth                                     |
| Engagement          | Engagement rate, cost per engagement                       | Saves, shares, comments quality                                |
| Video views         | ThruPlays / 6s views, cost per ThruPlay, view-through rate | Avg. watch time, hook rate                                     |
| Lead generation     | CPL, lead volume                                           | **Lead quality rate, cost per qualified lead, lead→sale rate** |
| Sales / conversions | ROAS, CPA, revenue                                         | AOV, conversion rate, new-customer share                       |
| App installs        | CPI, installs                                              | Day-7 retention, cost per in-app event                         |
| Retargeting         | Conversion rate, incremental ROAS                          | Frequency, audience fatigue                                    |

CPL is never treated as a universal success measure. Lead campaigns are judged with CRM outcomes.

## 6. Non-negotiable product rules

- Human approval for any spend, budget increase, publishing, or sensitive action.
- Configurable spend limits per company/campaign/day and a global emergency stop.
- Complete data isolation between companies.
- Mocked integrations are visibly labelled as such in the UI and API.
- Arabic and English UI with full RTL.

## 7. Out of scope (initially)

Public SaaS hosting, billing, marketplace of third-party plugins, platforms beyond Meta/TikTok/Snapchat.

## 8. Success metrics (product)

Time to launch a compliant campaign, % creatives approved first pass, objective-KPI improvement vs.
baseline, zero cross-tenant incidents, zero unapproved spend.
