# Contributing

This is proprietary software; contributions are by authorized team members only.

## Workflow

1. Branch from `main`: `feature/<phase>-<topic>` (humans) or `claude/<topic>` (AI agents).
2. Follow [AGENTS.md](AGENTS.md) — it is the binding engineering agreement.
3. Commit messages: Conventional Commits (`feat(api): ...`, `fix(web): ...`, `docs: ...`,
   `chore: ...`, `test: ...`, `refactor: ...`, `security: ...`).
4. Open a pull request using the template; CI must be green; at least one owner approval to merge.

## Local checks before pushing

```bash
pnpm check:all
```

```bash
pnpm test:e2e
```

## Adding a backend module

1. Create `apps/api/src/modules/<name>/` with `<name>.module.ts`, controller, service, and tests.
2. Define request/response schemas with Zod (shared ones in `packages/shared`).
3. Register the module in `app.module.ts`.
4. Document responsibilities and interfaces in `docs/ARCHITECTURE.md` (module catalogue).

## Adding a dependency

Use exact versions (`.npmrc` enforces `save-exact`). Check the license is permissive and run
`pnpm check:licenses` and `pnpm audit:deps`. Justify non-trivial additions in the PR.
