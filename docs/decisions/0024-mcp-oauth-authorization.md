# ADR-0024: OAuth 2.1 authorization for external MCP clients

- Status: accepted
- Date: 2026-12-15
- Phase: 13 (PP-13)

## Context

The MCP endpoint (`/api/v1/companies/:id/mcp`) accepted only first-party session cookies. External
MCP clients (desktop assistants, IDEs) need delegated, revocable, least-privilege access as required
by the MCP authorization specification.

## Decision

1. The API is both the **authorization server** and the **resource server**, built in-house on the
   existing session, RBAC and RLS layers (no new dependency): RFC 8414 and RFC 9728 metadata under
   `/.well-known/`, RFC 7591 dynamic client registration (public clients, redirect URIs restricted
   to https or loopback http), authorization code with **PKCE S256 only**, RFC 8707 `resource`
   indicator, RFC 7009 revocation.
2. **Consent** happens in the web app with the user's normal session (and MFA): the user picks one
   company and the scopes `mcp:tools:read` / `mcp:tools:write`. Tokens are bound to that user,
   that company and that MCP resource URL (audience); the permission guard rejects any other route
   or company, and platform-admin powers are never available through OAuth.
3. **Tokens:** opaque random values stored only as SHA-256 hashes. Codes live 60 s and are claimed
   atomically once; replaying a code revokes the whole grant. Access tokens live 60 min; refresh
   tokens 30 days and rotate on every use — reuse of an old refresh token revokes the family and is
   audited. Each issue re-checks membership and the `ai:use` permission.
4. **Scopes filter tools:** read tools need any scope; write and sensitive tools need
   `mcp:tools:write`, and sensitive tools still require human approval as before.
5. **Isolation:** `oauth_codes` and `oauth_tokens` are tenant tables under FORCE RLS; lookups by
   hash use transaction-local settings so no query can enumerate other users' tokens.
6. **Management:** users see and revoke connected apps on their Account page; retention purges
   expired codes and tokens.

## Consequences

Bearer-token routes skip cookie CSRF checks by construction (`@AllowBearer` only on MCP). Clients
that require confidential-client authentication or `client_credentials` are not supported.
