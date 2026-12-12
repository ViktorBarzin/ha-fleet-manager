# Implementation Plan: Rename a Site

**Branch**: `003-site-rename` | **Date**: 2026-12-12 | **Spec**: [spec.md](spec.md)

**Input**: Feature specification from `/specs/003-site-rename/spec.md`

## Summary

A new CLI verb, `homelab fleet rename <old> <new>`, renames a Site in 11 steps that each skip themselves when already done. It checks the Box answers, marks the Site as being renamed, which stops every other apply until the rename finishes, copies the Recovery key, rewrites the Box's bundle and names through a new `fleet-ops rename` verb, renames the Headscale node, moves the Terraform state to the new keys, writes the new key to the site list, and applies. The apply renames the repo, the tunnel, the DNS record and the ingress in place, and writes the Vault paths again with the same values. Then the CLI sets the boot server entry's slug through a new PATCH, waits for the new address, clears the Box's previous repo URL, and removes the old Recovery key path.

The Box keeps fetching through the rename because `site.yml` falls back to the previous repo URL: Forgejo has no SSH redirect after a rename. The fleet manager adds the `rename` Request kind and a Rename card, and the worker moves the stored rows to the new slug. Decisions and sources are in [research.md](research.md).

## Technical Context

**Language/Version**: Go (infra `homelab` CLI), OpenTofu/Terragrunt (infra `stacks/ha-fleet`, unchanged config), Bash and Ansible (`ha-fleet/fleet` Box tools and playbook), TypeScript on Bun 1.4.3 with TanStack Start (fleet manager and fleet-boot)

**Primary Dependencies**: Headscale v0.29.8 API (node rename), Forgejo API, providers svalabs/forgejo 1.7.0, go-gitea/gitea 0.8.1, cloudflare 5.30.0, vault 5.13.0

**Storage**: Vault KV (`_sites`, per-site paths), the ha-fleet Terraform state, fleet manager Postgres (`requests`, `site_status`, `box_events`, `reveals`, `planned_sites`, `site_photos`), fleet-boot Postgres (`entries`, `events`)

**Testing**: `go test ./cli/...` with fakes for Vault, tofu, SSH, Headscale and the boot server; `python3 -m unittest discover tests` in `ha-fleet/fleet` for `fleet-ops rename` and the fetch fallback; `bun run test` in fleet-boot; `bun run test` and `bun run test:e2e` here; the end-to-end run on `sim1` in [quickstart.md](quickstart.md)

**Target Platform**: Box hosts (Ubuntu 24.04), the homelab cluster (worker in `ha-fleet-ops`), Cloud (fleet-boot, the fleet manager web app)

**Project Type**: a fleet across five repos: playbook, CLI, boot server, web app with worker, infra

**Performance Goals**: a rename done within 10 minutes (`outcome.rename-under-10min`); the address back within 3 minutes (`outcome.address-back-3min`)

**Constraints**:
- No step may leave the Box without its tailnet connection or its config fetch (`rename.recoverable`).
- No `moved` block: Site slugs stay out of the public infra repo.
- The state moves happen after the `renaming_to` mark is set, so no other apply can run between them and the site list write.
- A CLI change reaches the worker only through a new worker image and the tag bump in infra `stacks/ha-fleet-manager/worker.tf`.
- The Box verb ships in a signed Release, and every Box runs it before the fleet manager offers Rename.

**Scale/Scope**: 1 real Box and 1 simulated Box today; a rename is rare

## Constitution Check

| Principle | Check |
|---|---|
| The web app changes the fleet only through Requests | Pass: the page queues a `rename` Request; the worker runs the CLI. The row move is the worker's own data. |
| A Request is parsed twice and runs with no shell | Pass: `to` is parsed with `SLUG_RE` on the page and again in the worker; argv only, no secret. |
| Only Fleet admins get in | Pass: the server function starts with `requireFleetAdmin`. |
| Fleet words | Pass: Site, Box, Request, Run, Release. |
| No client facts in the repo | Pass: spec, tests and examples use `site-a`, `site-b`, `sim1`, `sim2`. |
| Two paths to production | Pass: the plan includes the worker build and the tag bump. |

Re-checked after the design: no change.

## Project Structure

### Documentation (this feature)

```text
specs/003-site-rename/
├── plan.md
├── research.md
├── data-model.md
├── quickstart.md
├── contracts/interfaces.md
└── checklists/requirements.md
```

### Source Code

```text
ha-fleet/fleet (Forgejo, signed Release first)
├── tools/fleet-ops                 # rename verb
├── tools/fleet-ops-ssh             # allow "fleet-ops rename"
├── roles/base/tasks/main.yml       # sudoers line, preserve_hostname
├── site.yml                        # fetch fallback to site_repo_ssh_prev
└── tests/test_fleet_ops.py, tests/test_site_fetch.py

fleet-boot
├── src/routes/api/admin/entries/$serial.ts   # PATCH
└── src/server/fleet.server.ts (+ test)

infra
├── stacks/ha-fleet/main.tf         # deploy key title, create_before_destroy, rename-mark precondition
├── cli/fleet_rename.go (+ _test)   # the 11 steps
├── cli/fleet_api.go, fleet.go      # siteNodes accepts renaming_to; applyFleet refuses during a rename
├── cli/fleet_api.go                # Headscale node rename, boot PATCH
├── cli/fleet.go                    # slug message
├── cli/cmd_fleet.go                # help text
└── docs/architecture/ha-fleet.md   # "Renaming a Site"

this repo
├── src/lib/fleet.ts                # kind rename, parse
├── src/worker/argv.ts, worker.ts   # invocation, DOMAIN_KINDS
├── src/worker/status.ts            # row move, prune guard
├── src/server/*.functions.ts       # queueRename
├── src/routes/_fleet/sites/        # Rename card, old-slug notice
└── tests and e2e named by requirement ID
```

**Structure Decision**: The CLI owns the rename and its order. The Box gets one narrow verb, the boot server one narrow endpoint, and the web app queues the Request and moves its own rows.

## Delivery order

1. `ha-fleet/fleet` Release: `fleet-ops rename`, the fetch fallback, `preserve_hostname`. Wait until both Boxes report the Release.
2. fleet-boot: the PATCH.
3. infra: first the stack changes, applied once (the two current deploy keys are replaced, about one missed fetch each); then `homelab fleet rename`, tagged CLI release.
4. This repo: the Request kind, the page, the row move. Push builds the web app and the worker image; bump the worker tag in infra and apply `ha-fleet-manager`.
5. End to end on `sim1` per [quickstart.md](quickstart.md), with the resume test.
6. Rename the first real Site to the name Viktor gave.

## Complexity Tracking

No constitution violations.
