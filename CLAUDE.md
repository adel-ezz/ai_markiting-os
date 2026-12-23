# CLAUDE.md

Project instructions for Claude Code. The full, tool-agnostic rules live in AGENTS.md:

@AGENTS.md

## Session start checklist

1. Read `PROJECT_STATUS.md` (current phase, open issues, next step).
2. Read the ADRs in `docs/decisions/` relevant to the area you will touch.
3. Run `pnpm install && pnpm check:all` to confirm a green baseline before changing code.

## Session end checklist

1. `pnpm check:all` green (and `pnpm test:e2e` if web changed).
2. Update `PROJECT_STATUS.md` and `CHANGELOG.md`.
3. Commit to the working branch and push; never to `main` without approval.
