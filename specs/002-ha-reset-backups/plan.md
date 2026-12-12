# Implementation Plan: Home Assistant reset, golden base and backups

**Branch**: `002-ha-reset-backups` | **Date**: 2026-12-12 | **Spec**: [spec.md](spec.md)

**Input**: Feature specification from `/specs/002-ha-reset-backups/spec.md`

## Summary

Every Box sends a nightly encrypted Home Assistant backup to one WebDAV store on our Garage, 10 GiB for all Sites, each Site in its own folder. A Reset, from the fleet manager or a button in Home Assistant, backs up first, then deletes the Home Assistant VM disk. The playbook's existing rule then makes a new disk and provisions it from the golden backup, with the Site's own logins. A nightly timer exports the config to the Site repo for history. Decisions and sources: [research.md](research.md).

## Technical Context

**Language/Version**: Python 3.12 (Box tools, the system Python of Ubuntu 24.04), Ansible (playbook), Go (infra `homelab` CLI), TypeScript on Bun 1.4.3 with TanStack Start (fleet manager), OpenTofu/Terragrunt (infra)

**Primary Dependencies**: Home Assistant 2026.12.2 websocket and onboarding backup API, its `webdav` backup integration, rclone `serve webdav`, Garage v2.5 app buckets, libvirt

**Storage**: Garage bucket `ha-fleet-backups` (10 GiB quota); fleet manager Postgres tables `golden_uploads` and `backup_status`; Vault paths in [data-model.md](data-model.md)

**Testing**: `python3 -m unittest discover tests` (ha-fleet/fleet); `go test ./cli/...` (infra); `bun run test` and `bun run test:e2e` (this repo); the end-to-end run on the simulated Box in [quickstart.md](quickstart.md)

**Target Platform**: Box hosts (Ubuntu 24.04, Dell Wyse 5070) with an HAOS 18 VM; the homelab cluster

**Project Type**: a fleet across four repos: playbook, CLI, web app with worker, infra stacks

**Performance Goals**: a Reset ready within 60 minutes (`outcome.reset-under-60min`); a pre-Reset backup waits at most 15 minutes

**Constraints**:
- No Run contacts a provisioned Home Assistant.
- Secrets travel only on stdin or in the 0600 bundle.
- Boxes reach only our public endpoints.
- CI cannot write the fleet's Vault paths.
- The infra main checkout holds another session's staged change, so infra work happens in a separate clone.

**Scale/Scope**: 1 real Box today and a few per year; 7 nightly backups per Site; 10 GiB in total

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-check after Phase 1 design.*

| principle | check | result |
|---|---|---|
| The web app changes the fleet only through Requests | A Reset and a golden save are Requests (`reset`, `golden`). The web app writes the new table `golden_uploads`, the uploaded file and its secrets until the worker saves them. | Pass, with an amendment: add `golden_uploads` to the list of tables the web app writes |
| A Request is parsed twice and runs with no shell | Both kinds get patterns in `src/lib/fleet.ts` and in infra `cli/fleet.go`. The golden key and owner password go on stdin, never into argv or `args`. | Pass |
| Only Fleet admins get in | `/base`, the Reset action and the new reveal start with `requireFleetAdmin`. The Box-facing endpoints live on the Box and in the store, not in this app. | Pass |
| Fleet words | Site, Box, Request, Run, Fleet admin, Installer login. New words: golden backup, Reset, Site backup, backup store; add them to `GLOSSARY.md`. | Pass |
| No client facts in the repo | Tests use `sim1` and example values. Client config exists only in the private Site repo and in the store. | Pass |
| Two paths to production | The worker and the CLI change, so the plan includes a worker image build and the `worker.tf` tag bump. | Pass |

Re-checked after Phase 1: unchanged.

## Project Structure

### Documentation (this feature)

```text
specs/002-ha-reset-backups/
├── plan.md
├── research.md
├── data-model.md
├── quickstart.md
├── contracts/interfaces.md
└── tasks.md             # /speckit-tasks
```

### Source code

```text
ha-fleet/fleet (signed Release on main)
├── tools/ha-bootstrap                 # golden restore, owner rename, backup settings, Reset button, events
├── tools/fleet-reset                  # new: lock, pre-Reset backup, wipe, start fleet-pull
├── tools/fleet-reset-listen           # new: 192.168.100.1:8124, token check
├── tools/fleet-config-export          # new: nightly read-only export to the Site repo
├── tools/fleet-ops                    # new verb: reset (stdin JSON)
├── roles/ha_reset/                    # new: units for fleet-reset, the listener, the export timer
├── tests/test_ha_bootstrap.py, test_fleet_reset.py, test_fleet_reset_listen.py, test_fleet_config_export.py, test_fleet_ops.py
└── GLOSSARY.md, README.md

infra (separate clone, master)
├── cli/fleet.go                       # bundle fields, reset and golden patterns
├── cli/fleet_reset.go, fleet_golden.go (+ _test.go)
├── stacks/garage/main.tf              # app bucket ha-fleet-backups, quota_gib = 10
├── stacks/ha-fleet-backups/           # new: rclone webdav Deployment, Service, Ingress DNS-only, logins to Vault
├── stacks/ha-fleet/                   # backup_key, reset_token per Site
├── stacks/vault/ha_fleet.tf           # worker reads secret/garage-apps/ha-fleet-backups; web reads _backup_store
├── stacks/ha-fleet-manager/           # PrometheusRules; worker.tf image tag
└── docs/architecture/ha-fleet.md      # Backups, Reset, Golden base sections

ha-fleet-manager (this repo, master)
├── src/lib/fleet.ts                   # kinds reset, golden
├── src/server/db/schema.server.ts     # golden_uploads, backup_status (+ drizzle migration)
├── src/server/golden.server.ts, src/server/golden.functions.ts
├── src/routes/base.tsx                # golden backup page
├── src/routes/sites/$slug.tsx         # Reset dialog, Reset states, backup settings in the reveal
├── src/worker/                        # run reset and golden; store size and newest backup per Site
├── src/server/metrics.server.ts       # the three gauges
└── tests and e2e for each requirement ID
```

**Structure Decision**: The Box does the work: reset, export and provisioning live in the signed playbook. The CLI owns every fleet change, the web app queues Requests, and infra provides the store and the alerts.

## Delivery order

Each step ends in a state that can be checked.

| # | step | proves |
|---|---|---|
| 1 | Garage bucket + `stacks/ha-fleet-backups` + Vault paths; `curl` PUT/GET with both logins, and the golden login is refused on write | R1, R2 |
| 2 | CLI bundle fields and `stacks/ha-fleet` secrets; `homelab fleet add sim1` bundle has them | R11 |
| 3 | `ha-bootstrap`: backup settings and Reset button, without golden; install `sim1`, check quickstart 2 and 4.2 | `backup.*`, `reset.ha-button` |
| 4 | `fleet-reset`, listener, `fleet-ops reset`, CLI `fleet reset`; quickstart 3 and 4 | `reset.*` |
| 5 | Golden: CLI `golden save`, `ha-bootstrap` restore and owner rename; quickstart 1 | `golden.*` |
| 6 | Config export timer; quickstart 5 | `config.*` |
| 7 | Fleet manager: kinds, `/base`, Reset dialog, reveal, worker store poll, metrics; worker image and tag bump; PrometheusRules; quickstart 6 | UI, alerts |
| 8 | Docs: infra doc sections, fleet README and glossary, this repo's README and constitution amendment | |

ha1 is not reset by this plan. A Fleet admin sets its backups up by hand from the revealed settings, or Resets it when Viktor says so (spec Assumptions).

## Complexity Tracking

| Violation | Why Needed | Simpler Alternative Rejected Because |
|-----------|------------|-------------------------------------|
| The web app writes a fifth table, `golden_uploads`, which holds a key and a password until the worker runs | The upload comes from a browser, and the file is too large for a Request's `args`. Secrets may not go into `args`. | Uploading straight from the browser to the store would give the web app store credentials and skip the Request. |
| Two rclone processes in one pod | Boxes must read the golden backup and must not write it, and one rclone process serves one tree. | A per-Site bucket was declined by Viktor. The golden backup served by fleet-boot would add a second file path and a second Box login. |
