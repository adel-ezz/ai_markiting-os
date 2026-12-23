# Performance Budgets

`scripts/load/load-test.mjs` is a dependency-free load test (Node `fetch`). It registers a
synthetic user and company, then drives a mixed read and AI workload at fixed concurrency and fails
(exit 1) when a p95 budget or the 1 % error budget is breached. Rate limiting is not under test, so
run the API with high `RATE_LIMIT_MAX` / `AUTH_RATE_LIMIT_MAX` and `ALLOW_SELF_REGISTRATION=true`
against a **non-production** database.

```bash
node scripts/load/load-test.mjs http://127.0.0.1:3000 20 20   # base, seconds, concurrency
```

| Scenario                            | p95 budget |
| ----------------------------------- | ---------- |
| `GET /health`                       | 100 ms     |
| `GET /auth/session`                 | 150 ms     |
| `GET /companies`                    | 250 ms     |
| `GET /analytics/overview` (30 days) | 500 ms     |
| `GET /campaigns`                    | 300 ms     |
| `POST /ai/run` (mock provider)      | 1500 ms    |

Budgets cover server time only; real AI providers add their own latency, bounded by
`AI_PROVIDER_TIMEOUT_MS`.

## Measured baseline (2026-12-15)

Cloud container, 4 vCPU, single API process, local PostgreSQL 16, 20 concurrent clients, 20 s:
6,847 requests (342 req/s), 0 errors, all budgets met.

| Scenario           | p50 | p95 | p99 |
| ------------------ | --- | --- | --- |
| health             | 2   | 4   | 8   |
| auth/session       | 14  | 21  | 31  |
| companies          | 26  | 39  | 55  |
| analytics/overview | 85  | 126 | 166 |
| campaigns          | 49  | 73  | 99  |
| ai/run (mock)      | 156 | 223 | 279 |

These figures describe this environment only; re-run on the target hardware before go-live.
