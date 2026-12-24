# HA Fleet manager Constitution

## Core Principles

### The web app changes the fleet only through Requests
The web app writes only `requests`, `reveals`, `planned_sites` and `site_photos`, and has no Kubernetes rights and no Vault write. A Site photo is the app's own data and changes nothing on a Box, so it is no Request. The worker claims one queued Request at a time and runs `homelab fleet`; every fleet change goes through that CLI.

### A Request is parsed twice and runs with no shell
`src/lib/fleet.ts` holds the CLI's patterns from infra `cli/fleet.go`. The web app parses a Request with them before it inserts it, and the worker parses the stored row again before it runs the CLI without a shell. A secret never goes into argv or the stored args; it goes on stdin.

### Only Fleet admins get in
Every server function and `/api` route starts with `requireFleetAdmin`, the `HA Fleet Admins` group re-checked within a minute, and nobody is approved from inside the app. The one exception, `/api/installer/sites`, takes the Installer page's bearer token and answers with no Service tag, login or log.

### Fleet words
UI, code and specs use the fleet glossary (`GLOSSARY.md` in `ha-fleet/fleet`): Site, Box, Service tag, Enrollment, Run, Release, Rotation, Request, Fleet admin, Installer login, fleet default. Buttons say "apply config" for a Run; code and the Request kind stay `run`.

### No client facts in the repo
This repo is public. Client names, domains, addresses, Service tags and credentials go only to Vault, `homelab memory`, the private `ha-fleet/site-<slug>` repos and their private GitHub copies, never into code, tests, specs or commits.

### Two paths to production
A push to `master` builds and deploys the web app. The worker reaches production only when infra's `stacks/ha-fleet-manager/worker.tf` takes its new image tag, and a CLI change reaches the worker only through a new worker build, so a plan that changes the worker or the CLI includes that step.

Working rules for agents live in AGENTS.md; this file holds only what a plan for this repo must respect.

**Version**: 1.2.0 | **Ratified**: 2026-12-12 | **Last Amended**: 2026-12-24
