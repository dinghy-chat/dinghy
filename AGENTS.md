# Dinghy, for coding agents

Dinghy is a small live support chat that a team runs on one small server: one Docker image, Postgres and Valkey. Dinghy Cloud runs the same code, plus the billing in `ee/`. `CONTRIBUTING.md` has the setup, and `docs/architecture.md` explains how the parts fit together.

`bun run typecheck`, `bun run lint` and `bun run test` check the mechanical rules: the package manager, the license boundary, text keys, secrets in examples, mocks, the widget's size and the OpenAPI and migration files. Run them before you finish. This file holds only what they cannot check.

## What matters most

1. **Few moving parts.** Prefer the change with fewer parts, settings and dependencies. Self-hosting needs no third-party account or API key. Usage reports send only the fields listed in `docs/self-hosting.md`. Owners can turn reports off. Upgrades from versions without reporting keep it off.
2. **No lost or leaked data.** Every query on a tenant row runs through `withWorkspace` and filters by `workspace_id`. Row-level security is a second layer.
3. **Cheap to run.** A change that needs a bigger server is not a small change.

## Data and delivery

- A message and its event row commit in one transaction. Valkey carries only signals, and a client catches up from its cursor, so a lost signal never loses data.
- Background jobs use the event table and `SKIP LOCKED`. Alert delivery is at least once.
- A send carries an ID that the client made, so a retry cannot create a duplicate.
- Migrations go forward only and work on existing data.
- A product feature goes outside `ee/`.

## Judgment

- Delete before you add, in the same pull request. Do not comment code out.
- Extract a shared function at the third copy, and only when the copies change for the same reason.
- Build for the callers that exist now: no interface with one implementation, no option no caller passes.
- Name things after what they hold, in the product's words: workspace, operator, visitor, conversation. A boolean reads as a question.
- A value with meaning gets a named constant with its unit, such as `RETRY_DELAY_MS`. A value a self-hoster may change goes in settings.
- Validate at the edges with Zod and trust the types inside. Prefer a discriminated union to optional fields that exclude each other.
- Handle an error where you can act on it.
- One query per list, an index for every filter a route uses, and no I/O in a loop when a batch works. Show a measurement for any other speed-up.
- Comments say why. Match the code around you.

## Blog illustrations

Create a new thumbnail, share scene and in-article illustrations for every post. Never copy artwork from another page. Put each illustration beside the step it explains and include descriptive alt text. Check the rendered share image after running `bun run og:build`.

## Finishing

A bug fix or a change in behavior comes with a test that fails without it. A change that people see gets a line in `CHANGELOG.md` under Unreleased, and also an entry in `apps/operator/src/updates.ts` when operators notice it in the app or the widget.
