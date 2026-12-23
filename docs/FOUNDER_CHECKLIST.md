# Founder Checklist: from download to the first controlled live test

Plain-language steps, in order. Each says **why** it matters. Steps marked 💳 can cost money and
are yours alone to decide; the software never does them for you. Steps marked 🔑 need an account or
key that only you can create.

## A. Install and first start

1. **Install Node.js 22 LTS and PostgreSQL 16** (free, from nodejs.org and postgresql.org). Write
   down the password you choose for the `postgres` user.
   _Why:_ Node.js runs the app; PostgreSQL stores all data, separated per company.
2. **Download the release** (from GitHub Releases or a release package you build) and extract it.
3. **Double-click `Install AI Marketing OS.cmd`** and accept the administrator prompt. Choose
   **local** (only your computer, nothing exposed to the internet).
   _Why:_ the wizard checks your computer first and tells you exactly what is missing; local mode
   needs no domain and no certificate.
4. **Email settings:** use your Gmail or Outlook address with an **app password** (create one in
   your Google or Microsoft account security settings).
   _Why:_ password resets, email verification and invitations are sent by email; production mode
   refuses to run without it.
5. **Create the administrator** when the wizard asks (12+ characters, not a common password). On
   first sign-in, set up two-factor sign-in with an authenticator app.
   _Why:_ the administrator controls everything, so it must be protected by a second factor.
6. **Save the master key to a USB drive** when asked, and keep the drive somewhere safe.
   _Why:_ it decrypts the stored API keys and tokens. If the computer's disk fails without this
   copy, they cannot be recovered.

## B. License (needed for full use)

7. 🔑 **Generate the vendor signing key offline** (docs/LICENSING.md), then issue yourself a
   license. Without a license the app runs read-only.
   _Why:_ the signing key is what lets you sell licenses; it must never be on a server or GitHub.

## C. Connect AI

8. 🔑💳 **Create an API key** with Anthropic, OpenAI or Google (Gemini). A ChatGPT, Claude or
   Gemini chat subscription does **not** include API access.
9. In the app: **AI settings → Credentials**, store the key; choose the provider and model; set a
   **monthly budget** in AI settings.
   _Why:_ budgets stop runaway costs; the key is stored encrypted and never shown again.
10. 💳 **Approve one small test call** per provider and confirm **AI readiness** shows _Ready_.
    _Why:_ the AI adapters have only been tested against recorded examples, never a real call.

## D. Advertising accounts

11. 🔑 **Create developer apps** (one per platform you want): Meta for Developers (needs Business
    Verification and App Review), TikTok for Business, Snap Business Manager, Google Ads
    (developer token with Basic access). Details: docs/INTEGRATION_READINESS.md.
    _Why:_ platforms only allow access through an approved app you own.
12. Enter each app under **Administration → Ad platform developer apps**, leave it **disabled**,
    then enable it and connect **one test ad account** under **Ad platforms**.
13. Run **Sync** and compare the numbers with the platform's own reporting screens.
    _Why:_ this is the first time the integration meets real data; field mappings may need fixes.

## E. CRM

14. 🔑 Connect HubSpot, Zoho or Salesforce under **CRM connections** (read-only), or use **Leads →
    Import** (CSV/Excel) or the signed webhook.
    _Why:_ judging campaigns by qualified leads, bookings, attendance and sales (not just cheap
    leads) needs CRM outcomes.

## F. Limits and safety

15. Set **Spend controls** (committed budget limit, maximum daily budget, separate approver) and an
    **account daily cap** per ad connection under **Ad platforms → Manage ads**.
16. Set **KPI targets** and **Monitoring thresholds**; keep **automation level** low at first.
17. Find the **emergency stop** (Campaigns page) and try it once while nothing is live.
    _Why:_ every money-related action needs a human approval and stays within these limits.

## G. Teach the system your expertise

18. **Intelligence → Expertise base:** import your notes (CSV, Excel or PDF). Imported entries start
    **disabled**: read each one, correct it and enable only what is generally true for that
    industry or platform.
19. **Import historical campaign reports** (Intelligence → Recommendations → "Replay past campaign results") and
    read the recommendations the engine makes on your past data.
20. **Give feedback** on each recommendation (agree / partly / disagree, with your reasoning and a
    corrected action) and record real decisions in the **Decision journal**.
21. Check **Accuracy** monthly.
    _Why:_ your corrections and measured outcomes adjust how much each kind of recommendation is
    trusted. One note or one past result never becomes a universal rule on its own.

## H. First controlled live test

22. 💳 Choose **one platform, one account, one small campaign** with a daily budget you are happy to
    lose entirely, and a spend limit equal to it.
23. 💳 Only then set `AMOS_LIVE_AD_WRITES=true` (server setting) to allow changes beyond pausing.
    Create the campaign in the app (it is created paused), approve it, watch it daily in
    **Operations**, and compare spend with the platform's billing.
24. Turn `AMOS_LIVE_AD_WRITES` back off if anything looks wrong; the emergency stop pauses
    everything the app launched.

## I. Before selling to customers

25. 💳 **Lawyer review** of the draft EULA, privacy policy and data-processing agreement
    (docs/legal/); they are drafts and not in force.
26. 💳 **Independent penetration test.** The automated security tests are not a substitute.
27. Install once on a **real Windows 10/11 desktop** (CI used Windows Server).
28. Optional 💳: a code-signing certificate so Windows does not warn about the scripts.
