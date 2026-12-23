#!/usr/bin/env node
/**
 * Load test with performance budgets (PP-12, docs/PERFORMANCE.md). Dependency-free (Node fetch).
 * Synthetic data only: registers a user, creates a company, then drives read-heavy and AI (mock)
 * scenarios at fixed concurrency and checks p95 latency and error-rate budgets. Exit 1 on breach.
 * The API must run with high RATE_LIMIT_MAX / AUTH_RATE_LIMIT_MAX (rate limiting is not under test).
 * Usage: node scripts/load/load-test.mjs [apiBase] [durationSeconds] [concurrency]
 */
const [base = 'http://127.0.0.1:3000', seconds = '20', conc = '20'] = process.argv.slice(2);
const DURATION_MS = Number(seconds) * 1000;
const CONCURRENCY = Number(conc);

const BUDGETS = {
  'GET /health': { p95: 100 },
  'GET /auth/session': { p95: 150 },
  'GET /companies': { p95: 250 },
  'GET /analytics/overview': { p95: 500 },
  'GET /campaigns': { p95: 300 },
  'POST /ai/run (mock)': { p95: 1500 },
};
const MAX_ERROR_RATE = 0.01;

async function session() {
  const email = `load-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}@example.test`;
  const reg = await fetch(`${base}/api/v1/auth/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email, password: `Load-${Math.random()}-Pw1!`, displayName: 'Load' }),
  });
  if (reg.status !== 201) throw new Error(`register ${reg.status}`);
  const cookie = reg.headers
    .getSetCookie()
    .map((c) => c.split(';')[0])
    .join('; ');
  const { csrfToken } = await reg.json();
  const co = await fetch(`${base}/api/v1/companies`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie, 'x-csrf-token': csrfToken },
    body: JSON.stringify({ name: 'Load Co', slug: `load-${Date.now().toString(36)}` }),
  });
  if (co.status !== 201) throw new Error(`company ${co.status}`);
  return { cookie, csrf: csrfToken, companyId: (await co.json()).id };
}

const s = await session();
const today = new Date().toISOString().slice(0, 10);
const from = new Date(Date.now() - 29 * 86_400_000).toISOString().slice(0, 10);
const c = `${base}/api/v1/companies/${s.companyId}`;
const scenarios = [
  ['GET /health', () => fetch(`${base}/api/v1/health`)],
  [
    'GET /auth/session',
    () => fetch(`${base}/api/v1/auth/session`, { headers: { cookie: s.cookie } }),
  ],
  ['GET /companies', () => fetch(`${base}/api/v1/companies`, { headers: { cookie: s.cookie } })],
  [
    'GET /analytics/overview',
    () =>
      fetch(`${c}/analytics/overview?from=${from}&to=${today}`, { headers: { cookie: s.cookie } }),
  ],
  ['GET /campaigns', () => fetch(`${c}/campaigns`, { headers: { cookie: s.cookie } })],
  [
    'POST /ai/run (mock)',
    () =>
      fetch(`${c}/ai/run`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: s.cookie, 'x-csrf-token': s.csrf },
        body: JSON.stringify({ message: 'Summarise our brand voice in one line.' }),
      }),
  ],
];
// AI calls are metered: raise this company's synthetic budget so the run is not budget-limited.
await fetch(`${c}/ai/settings`, {
  method: 'PUT',
  headers: { 'content-type': 'application/json', cookie: s.cookie, 'x-csrf-token': s.csrf },
  body: JSON.stringify({
    monthlyTokenLimit: 1_000_000_000,
    monthlyCostLimitMicros: 1_000_000_000_000,
  }),
});

const stats = new Map(scenarios.map(([n]) => [n, { lat: [], errors: 0 }]));
const end = Date.now() + DURATION_MS;
let i = 0;
async function worker() {
  while (Date.now() < end) {
    const [name, run] = scenarios[i++ % scenarios.length];
    const t0 = performance.now();
    try {
      const res = await run();
      await res.arrayBuffer();
      if (res.status >= 400) stats.get(name).errors += 1;
    } catch {
      stats.get(name).errors += 1;
    }
    stats.get(name).lat.push(performance.now() - t0);
  }
}
await Promise.all(Array.from({ length: CONCURRENCY }, worker));

const pct = (arr, p) => {
  const sorted = [...arr].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))] ?? 0;
};
let failed = false;
const rows = [];
let total = 0;
for (const [name, { lat, errors }] of stats) {
  total += lat.length;
  const p95 = pct(lat, 95);
  const rate = lat.length ? errors / lat.length : 1;
  const ok = p95 <= BUDGETS[name].p95 && rate <= MAX_ERROR_RATE;
  if (!ok) failed = true;
  rows.push({
    scenario: name,
    requests: lat.length,
    p50_ms: Math.round(pct(lat, 50)),
    p95_ms: Math.round(p95),
    p99_ms: Math.round(pct(lat, 99)),
    budget_p95_ms: BUDGETS[name].p95,
    error_rate: Number(rate.toFixed(4)),
    pass: ok,
  });
}
console.table(rows);
console.log(
  `Total ${total} requests in ${seconds}s at concurrency ${CONCURRENCY} (${Math.round(total / Number(seconds))} req/s)`,
);
if (failed) {
  console.error('Performance budget breached.');
  process.exit(1);
}
