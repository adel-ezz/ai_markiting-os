# Software Requirements Specification (SRS)

Requirement IDs are stable; reference them in tests and PRs. Priority: M = must, S = should.

## 1. Functional requirements (by module)

| ID          | Requirement                                                                             | Phase | P   |
| ----------- | --------------------------------------------------------------------------------------- | ----- | --- |
| FR-AUTH-01  | Users authenticate with email + password (Argon2id); sessions expire and can be revoked | 01    | M   |
| FR-AUTH-02  | MFA (TOTP) supported and enforceable per company                                        | 01    | S   |
| FR-RBAC-01  | Every endpoint declares required permission; default deny                               | 01    | M   |
| FR-TEN-01   | A user may belong to several companies with a role per company                          | 01    | M   |
| FR-TEN-02   | All tenant data access is scoped by company and enforced by DB RLS                      | 01    | M   |
| FR-AUD-01   | All mutations and sensitive reads are written to an append-only audit log               | 01    | M   |
| FR-SEC-01   | Third-party credentials are encrypted at rest and never returned after creation         | 01    | M   |
| FR-RET-01   | Configurable retention; company data export and hard deletion                           | 01    | M   |
| FR-AI-01    | AI providers are accessed via a provider-agnostic adapter interface                     | 02    | M   |
| FR-AI-02    | AI tools (MCP) execute only through authorized backend services with scoped permissions | 02    | M   |
| FR-AI-03    | AI usage and cost are metered per company                                               | 02    | M   |
| FR-KNOW-01  | Company knowledge base with retrieval restricted to the company                         | 02    | M   |
| FR-BRAND-01 | Brand kit capture and automated compliance checks on generated content                  | 03    | M   |
| FR-ASSET-01 | Secure upload: allow-listed types by content sniffing, size limits, quarantine          | 03    | M   |
| FR-RES-01   | Research fetchers use an egress allow-list and SSRF protections                         | 04    | M   |
| FR-STRAT-01 | Campaign plans define objective and objective-appropriate KPIs                          | 04    | M   |
| FR-CRE-01   | Text/image/video generation with variants and brand checks                              | 05–06 | M   |
| FR-QC-01    | Creatives require QC + human approval before becoming publishable                       | 06    | M   |
| FR-ADS-01   | OAuth connection to Meta, TikTok, Snapchat via official APIs                            | 07    | M   |
| FR-CAMP-01  | Spend-affecting operations require an approval record                                   | 08    | M   |
| FR-CAMP-02  | Spend limits (company/campaign/day) and emergency stop block execution                  | 08    | M   |
| FR-ANA-01   | KPI engine evaluates campaigns according to their objective                             | 09    | M   |
| FR-CRM-01   | Lead quality and revenue attribution from CRM data                                      | 10    | M   |
| FR-OPT-01   | Recommendations are explainable and respect autonomy level                              | 11    | M   |
| FR-UI-01    | UI available in English and Arabic with RTL layout                                      | 00+   | M   |

## 2. Non-functional requirements

| ID           | Requirement                                                                    |
| ------------ | ------------------------------------------------------------------------------ |
| NFR-SEC-01   | OWASP ASVS 4.0 Level 2 as target for all externally reachable functions        |
| NFR-SEC-02   | No secrets in source control; secret scanning in CI                            |
| NFR-OBS-01   | Structured JSON logs with request IDs; sensitive values redacted               |
| NFR-ERR-01   | All errors returned in the standard envelope with a stable error code          |
| NFR-API-01   | APIs are versioned (`/api/v1`) and documented with OpenAPI                     |
| NFR-PERF-01  | p95 < 300 ms for CRUD endpoints on reference hardware (validated Phase 13)     |
| NFR-PORT-01  | Runs on Windows 10/11 and Linux; Docker-compatible                             |
| NFR-MAINT-01 | Strict TypeScript; lint with zero warnings; tests required for new behavior    |
| NFR-LIC-01   | Only permissively licensed dependencies (MIT/Apache-2.0/BSD/ISC or equivalent) |
| NFR-I18N-01  | All user-facing strings externalized; EN and AR complete                       |
| NFR-A11Y-01  | WCAG 2.2 AA (validated Phase 12)                                               |

## 3. Constraints

No paid services during development; customer-supplied credentials only via official APIs;
provider independence for AI.
