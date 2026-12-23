# Data Processing Agreement — AI Marketing OS (Media Point)

> **DRAFT FOR LEGAL REVIEW — not legal advice, not in force.** See [README.md](README.md).

This Data Processing Agreement ("DPA") forms part of the agreement between the Customer
(controller) and `[VENDOR LEGAL NAME]` (processor) for the Software and related services.

## 1. Scope

This DPA applies when the Vendor processes personal data on the Customer's behalf: (a) when the
Vendor hosts the Software, or (b) when the Customer gives the Vendor access to a self-hosted
installation or to data for support. A self-hosted installation without Vendor access involves no
processing by the Vendor.

## 2. Details of processing

| Item               | Description                                                                                                                                                            |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Subject matter     | Operating the marketing platform: company memory, content and creative production, campaign management, analytics, CRM and lead handling                               |
| Duration           | The term of the agreement, plus the deletion period in section 9                                                                                                       |
| Data subjects      | Customer's users; leads and customers of the Customer's companies; people mentioned in uploaded content                                                                |
| Categories of data | Identity and contact data; account and security data (password hashes, MFA, sessions, IP addresses in audit logs); lead data from ad forms and CRM; content and assets |
| Special categories | Not intended. The Customer must not upload special-category data unless the law allows it and the parties agree additional measures                                    |
| Purpose            | Providing the services instructed by the Customer                                                                                                                      |

## 3. Vendor obligations

The Vendor will: process personal data only on the Customer's documented instructions (the
agreement, this DPA and the Customer's use of the Software's features); ensure people who process
it are bound by confidentiality; implement the measures in Annex 1; assist the Customer with
data-subject requests and with impact assessments; and inform the Customer without undue delay,
and within `[48] hours` where feasible, after becoming aware of a personal-data breach.

## 4. Third-party services chosen by the Customer

AI providers, advertising platforms, CRM systems and email servers that the Customer connects with
its own credentials are the Customer's own processors or independent controllers under the
Customer's agreements with them. They are **not** sub-processors of the Vendor. The Software sends
them data only when a user or an approved action uses that integration. Before sending content to an
AI provider, the Software removes email addresses and phone numbers from prompts.

## 5. Sub-processors (hosted service only)

The Vendor will list its sub-processors (for example hosting and email) in Annex 2, give at least
30 days' notice of changes, and let the Customer object on reasonable grounds.

## 6. International transfers

`[To complete after legal review: transfer mechanisms, e.g. Standard Contractual Clauses.]`

## 7. Audits

The Vendor will make available information needed to demonstrate compliance, and allow audits by
the Customer or an auditor it appoints, on reasonable notice, at most once a year unless a breach
or authority requires it.

## 8. Customer obligations

The Customer is responsible for the lawfulness of processing, including the legal basis for
importing leads from advertising platforms and for using AI features on personal data, and for
configuring retention windows, user roles and approvals in the Software.

## 9. Return and deletion

At the end of the services the Customer may export its data. The Vendor will then delete Customer
personal data within `[30] days`, except audit trails of deleted companies, which the Software keeps
for 365 days after deletion for security and accountability and then purges, and except where the
law requires retention.

## Annex 1 — Technical and organisational measures (as implemented in the Software)

- **Tenant isolation**: every company's data is separated by PostgreSQL row-level security that the
  application database role cannot bypass; tested with direct database tests.
- **Access control**: role-based permissions per company; least-privilege roles; platform
  administrators' access to a company is logged.
- **Authentication**: password hashing (Argon2id), breached-password check, account lockout and
  rate limiting, multi-factor authentication, email verification, secure session cookies, CSRF
  protection.
- **Encryption**: credentials (AI keys, ad-platform tokens) encrypted at rest with AES-256-GCM
  under a master key held outside the database (Windows: DPAPI); TLS required in production.
- **Audit**: append-only audit log of security-relevant and data-changing actions.
- **Retention**: per-company windows for audit records (365–3650 days), AI usage (400–3650),
  conversations (7–3650), notifications (7–3650) and knowledge documents (optional), enforced by a
  daily job.
- **Financial and publishing controls**: human approval for spend and external publication,
  spending limits, emergency stop, live writes disabled by default.
- **AI safeguards**: prompt-injection defences, tool permissions re-checked at execution, personal
  data minimisation in prompts, per-company token and cost budgets.
- **Secure development**: automated tests, dependency vulnerability and licence scanning, secret
  scanning and dynamic security scans in continuous integration.
- **Backups**: scheduled database and asset backups; stored credentials inside them stay encrypted
  and the master key is kept out of backups (customer-operated in
  self-hosted installations).

## Annex 2 — Sub-processors

`[List for the hosted service, if offered. None for self-hosted installations.]`
