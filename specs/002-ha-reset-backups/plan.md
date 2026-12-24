# Implementation Plan: Home Assistant reset, golden base and backups

**Branch**: `002-ha-reset-backups` | **Date**: 2026-12-12, extended 2026-12-24 | **Spec**: [spec.md](spec.md)

**Input**: Feature specification from `/specs/002-ha-reset-backups/spec.md`

## Summary

Every Box sends a weekly encrypted Home Assistant backup, Sundays at 02:00 Site time, to one WebDAV store on our Garage. The store holds 10 GiB for all Sites, and each Site has its own login, derived from one secret, that reaches only its folder.

A Reset, from the fleet manager or a button in Home Assistant, holds the Run lock, backs up to the store, then deletes the Home Assistant VM disk. The playbook makes a new disk and provisions it. Provisioning onboards the Site admin first, then restores the golden backup saved from the devvm, renames its owner and revokes its tokens.

A nightly timer exports the config to the Site repo for history. Decisions, sources and the challengers' findings are in [research.md](research.md).

**2026-12-24 (User Stories 6 and 7)**: the export commits every night with a stamp. `homelab fleet mirror` gives each fleet repo a private GitHub copy through a Forgejo push mirror, with the fleet's own GitHub token. `fleet add`, `rename` and `remove` call it. The worker reads the mirrors' and exports' state every 10 minutes into `repo_status`, and the web app exports it. Three new alerts join the group "HA fleet manager", and Viktor's notify settings send that group to Slack. Research R13 to R17.

## Technical Context

**Language/Version**: Python 3.12 (Box tools, the system Python of Ubuntu 24.04), Ansible (playbook), Go (infra `homelab` CLI), TypeScript on Bun 1.4.3 with TanStack Start (fleet manager), OpenTofu/Terragrunt (infra)

**Primary Dependencies**: Home Assistant 2026.12.2 websocket and onboarding backup API, its `webdav` backup integration, rclone `serve webdav`, Garage v2.5 app buckets, libvirt

**Storage**: Garage bucket `ha-fleet-backups` (10 GiB quota); fleet manager Postgres table `backup_status`, written by the worker; Vault paths in [data-model.md](data-model.md)

**Testing**: `python3 -m unittest discover tests` (ha-fleet/fleet); `go test ./cli/...` (infra); `bun run test` and `bun run test:e2e` (this repo); the end-to-end run on the simulated Box in [quickstart.md](quickstart.md)

**Target Platform**: Box hosts (Ubuntu 24.04, Dell Wyse 5070) with an HAOS 18 VM; the homelab cluster

**Project Type**: a fleet across four repos: playbook, CLI, web app with worker, infra stacks

**Performance Goals**: a Reset ready within 60 minutes (`outcome.reset-under-60min`); a pre-Reset backup waits at most 15 minutes

**Constraints**:
- No Run contacts a provisioned Home Assistant.
- ha-fleet-bot reaches only the ha-fleet org, plus admin on `viktor/fleet-boot` alone (Viktor, 2026-12-24). The GitHub token is read from Vault by the CLI and never passed in argv.
- Neither Forgejo Terraform provider has a push-mirror resource, so mirrors are made through Forgejo's REST API by the CLI.
- Secrets travel only on stdin or in the 0600 bundle.
- Boxes reach only our public endpoints.
- CI cannot write `secret/ha-fleet/*`, so the store's secrets go to `secret/ha-fleet-backups`.
- The infra main checkout holds another session's staged change, so infra work happens in a separate clone.

**Scale/Scope**: 1 real Box today and a few per year; 4 weekly backups per Site; 10 GiB in total

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-check after Phase 1 design.*

| principle | check | result |
|---|---|---|
| The web app changes the fleet only through Requests | A Reset is Request `reset`. The golden backup is saved with the CLI on the devvm, not through the web app. The web app writes no new table; the worker writes `backup_status`. | Pass |
| A Request is parsed twice and runs with no shell | `reset` gets a pattern in `src/lib/fleet.ts` and in infra `cli/fleet.go`. The Reset's secrets go on stdin to fleet-ops. The golden key and login go to the CLI on the terminal or stdin, never into argv. | Pass |
| Only Fleet admins get in | `/base`, the Reset action and the new reveal start with `requireFleetAdmin`. The Box-facing endpoints live on the Box and in the store, not in this app. | Pass |
| Fleet words | Site, Box, Request, Run, Fleet admin, Installer login. New words: golden backup, Reset, Site backup, backup store; add them to `GLOSSARY.md`. | Pass |
| No client facts in the repo | Tests use `sim1` and example values. Client config exists only in the private Site repo, its private GitHub copy and the store. The principle is amended (1.2.0) to name the private GitHub copies. | Pass |
| Two paths to production | The worker and the CLI change, so the plan includes a worker image build and the `worker.tf` tag bump. | Pass |

Re-checked after Phase 1: unchanged.

2026-12-24 check: `homelab fleet mirror` is a fleet change made by the CLI; the web app queues nothing new, and the worker only reads `mirror --check`. No Request carries the token. New words: GitHub copy (add to `GLOSSARY.md`). The worker and CLI change again, so the delivery order ends with a worker build and tag bump. Pass.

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
├── tools/fleet-ops, tools/fleet-ops-ssh  # new verb: reset (stdin JSON); sudoers in roles/base
├── install/box/fleet-pull             # --locked; both install template copies (with fleet-boot)
├── roles/ha_reset/                    # new: units for fleet-reset, the listener, the export timer
├── tests/test_ha_bootstrap.py, test_fleet_reset.py, test_fleet_reset_listen.py, test_fleet_config_export.py, test_fleet_ops.py
└── GLOSSARY.md, README.md

infra (separate clone, master)
├── cli/fleet.go                       # bundle fields, reset pattern
├── cli/fleet_reset.go, fleet_golden.go (+ _test.go)
├── stacks/garage/main.tf              # app bucket ha-fleet-backups, quota_gib = 10
├── stacks/ha-fleet-backups/           # new: rclone webdav (3 paths, fleet-auth), Ingress DNS-only, secret/ha-fleet-backups
├── stacks/ha-fleet/                   # backup_key, reset_token, store login per Site
├── stacks/vault/ha_fleet.tf           # ha-fleet-ops reads secret/ha-fleet-backups; CI role writes it
├── stacks/ha-fleet-manager/           # PrometheusRules; worker.tf image tag
└── docs/architecture/ha-fleet.md      # Backups, Reset, Golden base sections

ha-fleet-manager (this repo, master)
├── src/lib/fleet.ts                   # kind reset
├── src/server/db/schema.server.ts     # backup_status (+ drizzle migration)
├── src/routes/base.tsx                # current golden backup, read only
├── src/routes/sites/$slug.tsx         # Reset dialog, Reset states, backup settings in the reveal
├── src/worker/                        # run reset; store poll: sizes, newest per Site, pruning, golden
├── src/server/metrics.server.ts       # the three gauges
└── tests and e2e for each requirement ID
```

2026-12-24 additions:

```text
ha-fleet/fleet:   tools/fleet-config-export (stamp, commit every night), tests/test_fleet_config_export.py, GLOSSARY.md
infra:            cli/fleet_mirror.go (+ _test.go): mirror <slug>|--all [--check] [--json]; add, rename, remove call it
                  stacks/forgejo-acl: forgejo_collaborator ha-fleet-bot admin on viktor/fleet-boot
                  stacks/monitoring prometheus_chart_values.tpl: 3 rules in "HA fleet manager"; tests/ha-fleet-alerts/
                  docs/architecture/ha-fleet.md: Backups fix (weekly), new "GitHub copies" section; stacks/ha-fleet-manager/worker.tf tag
Vault:            secret/ha-fleet/_github token (written by an admin)
this repo:        src/server/db/schema.server.ts repo_status (+ migration); src/worker/repos.ts; src/server/metrics.server.ts;
                  .specify/memory/constitution.md 1.2.0; AGENTS.md rule; README
```

**Structure Decision**: The Box does the work: reset, export and provisioning live in the signed playbook. The CLI owns every fleet change, the web app queues Requests, and infra provides the store and the alerts.

## Delivery order

Each step ends in a state that can be checked.

| # | step | proves |
|---|---|---|
| 1 | Garage bucket + `stacks/ha-fleet-backups` + Vault path; with `curl`: a Site login writes only its folder and reads `golden/`, another Site's folder and `golden/` writes are refused, a revoked login is refused | R1, R2 |
| 2 | `stacks/ha-fleet` per-Site secrets and CLI bundle fields; `homelab fleet add sim1` bundle has them | R11 |
| 3 | `ha-bootstrap`: backup settings and Reset button, without golden; install `sim1`, check quickstart 2 and 4.2 | `backup.*`, `reset.ha-button` |
| 4 | `fleet-reset`, `fleet-pull --locked`, listener, `fleet-ops reset`, CLI `fleet reset`; quickstart 3 and 4 | `reset.*` |
| 5 | Golden: CLI `golden save`, `ha-bootstrap` restore, owner rename and token revoke; quickstart 1 | `golden.*` |
| 6 | Config export timer; quickstart 5 | `config.*` |
| 7 | Fleet manager: kind `reset`, `/base`, Reset dialog, reveal, worker store poll and pruning, metrics; worker image and tag bump; PrometheusRules; quickstart 6 | UI, alerts |
| 8 | Docs: infra doc sections, fleet README and glossary, this repo's README | |

2026-12-24 steps:

| # | step | proves |
|---|---|---|
| 9 | Viktor makes the fine-grained token (All repositories; Administration, Repository creation and Contents write; no expiry); it goes to Vault `secret/ha-fleet/_github` through a secret prompt | `mirror.own-token` |
| 10 | `stacks/forgejo-acl`: ha-fleet-bot admin on `viktor/fleet-boot` | R15 |
| 11 | CLI `fleet mirror` with tests against a fake Forgejo and GitHub; `homelab fleet mirror --all` on the live fleet, twice: the second run changes nothing | `mirror.fleet-repos`, `mirror.private`, `mirror.repair` |
| 12 | CLI `add`, `rename`, `remove` call it; quickstart 8 on `sim2` | `mirror.on-add`, `mirror.on-rename`, `mirror.kept-on-remove` |
| 13 | Export stamp: signed Release; one night later every Site repo and its GitHub copy has the stamp commit | `config.nightly-commit`, `outcome.config-off-site` |
| 14 | Worker `repo_status` poll, metrics, worker build and tag bump | inputs of the alerts |
| 15 | Alert rules and their tests; Viktor's notify group setting; quickstart 9 | `config.alert-stale`, `mirror.alert-broken`, `backup.alert-upload-refused`, `alert.reaches-viktor` |
| 16 | Docs: infra doc, constitution, AGENTS.md rule, README, glossary | |

ha1 is not reset by this plan. A Fleet admin sets its backups up by hand from the revealed settings, or Resets it when Viktor says so (spec Assumptions).

## Complexity Tracking

| Violation | Why Needed | Simpler Alternative Rejected Because |
|-----------|------------|-------------------------------------|
| ha-fleet-bot gets admin on one repo outside its org (`viktor/fleet-boot`) | Forgejo lets only a repo admin create or read a push mirror, and the boot server is a fleet part. | Moving the repo into the org changes Cloud's build source and every clone's address with no SSH redirect; a hand-made mirror has no alert. |
| Three rclone processes in one pod, with a login check | Each Site must reach only its own folder, Boxes must read the golden backup and not write it, and one rclone process serves one tree. | A shared login lets one Box delete every Site's backups. A bucket per Site needs a step for every Site, and Viktor chose the derived login on 2026-12-12. |
