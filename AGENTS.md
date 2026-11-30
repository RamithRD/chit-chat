# AGENTS.md

ChitChat is a real-time 1-to-1 messaging app: a Node/Express/WebSocket server
with PostgreSQL and a React client. It is an npm-workspaces monorepo (`shared`,
`server`, `client`) that must always run with `docker compose up`.

## Commands

- Install: `npm ci`
- Dev: `docker compose -f docker-compose.yml -f docker-compose.dev.yml up -d db`, then `npm run dev`
- Typecheck: `npm run typecheck`
- Lint: `npm run lint`
- Test: `npm test` (needs the dev database container running; uses its own database, `chitchat_test`, created on first run)
- Smoke: `npm run smoke` (builds the containers under a separate Compose project on port 3100 and sends a message through them)
- Full stack: `docker compose up --build` (app on http://localhost:3000)

## Conventions

- `docs/PROTOCOL.md` is the source of truth for the message protocol. Code follows the spec.
- Comments explain why, not what.
- Configuration comes from environment variables. Add new ones to `.env.example`.

## Boundaries

Always:

- Keep changes small and focused on the task.
- Run typecheck, lint and test before reporting done, and report the results.

Ask first:

- Adding or upgrading a dependency.
- Changing the message protocol, the database schema, authentication,
  or anything under `server/src/realtime` and `client/src/socket.ts`.
  These must stay consistent with the spec.
- Anything ambiguous or in conflict with `docs/PROTOCOL.md`.

Never:

- Commit or push. Leave changes in the working tree for review.
- Edit an applied migration. Add a new one instead.
- Put secrets in the repo.

## Commits

Format: `Area: short imperative description`, e.g. `Core: add migration runner`.
Areas: Infra, Core, Auth, Realtime, Messaging, Client, Test, Docs, Chore.

## Branches

Feature branch -> PR into `dev` (rebase merge) -> `dev` into `main` at milestones.
CI must pass before merging.
