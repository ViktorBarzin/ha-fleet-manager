# Research: Rename a Site

Sources are the code at the versions the fleet runs, read on 2026-12-12: infra `cli/fleet*.go` and `stacks/ha-fleet`, `ha-fleet/fleet` at 41e7292, fleet-boot at 4900986, this repo at b4957d4, and the provider and server sources named in each section.

## R1. Terraform state moves, not `moved` blocks

- **Decision**: the CLI runs `tofu state mv` (through `scripts/tg`) for every resource keyed by the old slug, under the `stack:ha-fleet` presence claim, then writes the new key to `secret/ha-fleet/_sites`, then applies.
- **Rationale**: every per-site resource uses `for_each` over the slug (`main.tf:121-162,179-214,243-334`). Without a move the apply destroys and recreates them: new passwords, a new deploy key and a new tunnel token, which breaks the Box. A `moved` block holds literal keys, so it would put Site slugs into the public infra repo.
- **Order**: state first, `_sites` second. A stop between the two leaves the state at the new key and `_sites` at the old one. The rerun finds no old addresses to move, writes `_sites` and applies.
- **Finding (both challengers)**: in that window, any other apply destroys the Site: another worker Request (`add`, `exempt`, `tunnel rotate`, a domain move all call `applyFleet`, `cli/fleet.go:581-583`), another admin, or CI on an infra push (`.woodpecker/default.yml:213,258`). The plan sees state keys `_sites` lacks, deletes the repo, the tunnel and the passwords, and purges the Vault paths. The presence claim does not stop it: `presence claim` warns and exits 0 when someone else holds the claim (`playbooks/files/devvm/presence:220-225`).
- **Decision: a rename mark in the site list.** Step 2 writes `renaming_to: <new>` into `_sites[<old>]` with check-and-set, before anything else changes. A `lifecycle.precondition` on `forgejo_organization.ha_fleet` fails every plan while any Site has `renaming_to`, so no apply can run in the window, whoever starts it. `applyFleet` refuses with a message that names the rename. Step 6 writes `_sites[<new>]` without `renaming_to` and with `renamed_from: <old>`, and step 11 removes `renamed_from`. `fleetSite` keeps both fields, so other writers do not drop them. `tofu state mv` and `state rm` evaluate no precondition, so step 5 still runs.
- **Resume pairing**: a rerun with `_sites` already at `<new>` counts steps 2 to 6 as done only when `_sites[<new>].renamed_from` is `<old>`. Without it the pair is refused (`rename.pair-checked`).
- **Alternatives**: a per-tunnel slug field, which reuses the zero-downtime domain move. Rejected: Viktor accepted 1 to 2 minutes of downtime, and the field touches every hostname path in the CLI and the stack.

## R2. What each provider does when the slug changes

| Resource | Changed attribute | Effect | Source |
|---|---|---|---|
| `forgejo_repository.site` (svalabs 1.7.0) | `name` | in place: PATCH to the old name from state | `repository_resource.go:513-516,1729-1732` |
| `forgejo_deploy_key.site` | `title` | replace, same key and repo ID | `deploy_key_resource.go:107-112` |
| `gitea_repository_file.site_settings` (go-gitea 0.8.1) | `name` | replace. The destroy's DELETE goes to the old name, and Forgejo answers it with a 301 that Go turns into a GET, so the file is not deleted | `resource_gitea_repository_file.go:342,464-467` |
| `cloudflare_zero_trust_tunnel_cloudflared.site` (5.30.0) | `name` | in place (PATCH); tunnel ID and token stay | `schema.go:60-68`, `resource.go:125` |
| `cloudflare_dns_record.site` | `name` | in place, by record ID | `dns_record/schema.go:50,111`, `resource.go:147` |
| `cloudflare_zero_trust_tunnel_cloudflared_config.site` | ingress `hostname` | in place (PUT) | `schema.go:62`, `resource.go:102` |
| `vault_kv_secret_v2.site`, `.login` | `path` | replace, with the same values from the moved passwords | `main.tf:305-334` |

- **Decision**: the CLI runs `state rm` on the old `gitea_repository_file` address instead of `state mv`. The apply then creates it under the new key with `overwrite = true` (already set, `main.tf:144`), which updates the existing `site.yml`.
- **Decision: the deploy key title stops naming the slug.** The title is `box <slug>` (`main.tf:161`). Its replace is destroy-first, and a failed create would leave the Box with no key on either repo name. The title becomes `Box deploy key` for every Site, shipped and applied once before the rename verb. That one apply replaces the keys of the two current Sites; each Box misses at most one fetch and keeps its last copy.
- **Decision**: `vault_kv_secret_v2.site` and `.login` get `create_before_destroy = true`. The paths differ, so the new path is written before the old one is purged (`rename.secrets`).

## R3. The Box's repo address across the rename

- **Finding**: Forgejo's SSH `serv` looks repositories up by name only, with no redirect (`routers/private/serv.go:164-176`, v14.0.5 and v15.0.13). HTTPS follows the rename redirect (`githttp.go:115`). The deploy key stays attached, because it is keyed by repo ID (`ssh_key_deploy.go:31`).
- **Finding**: the Box fetches over SSH from `bundle.site_repo_ssh`, which nothing rewrites after install (`site.yml:44-55`). A failed fetch keeps the last copy (`failed_when: false`).
- **Decision**: a new verb `fleet-ops rename` writes the new slug, address and repo URL into the bundle, and keeps the old repo URL as `site_repo_ssh_prev`. `site.yml` fetches from `site_repo_ssh` and, if that fails, from `site_repo_ssh_prev`. So the Box fetches before, during and after the repo rename, and after a stop at any step. The CLI's last step runs the verb again without the previous URL, which clears it.
- **Repo URL form**: Vault and every bundle hold `ssh://git@git.viktorbarzin.me/ha-fleet/site-<slug>.git` (`main.tf:315`, `cli/fleet.go:451`). The verb checks that form.
- **The fallback task**: the fetch uses `ignore_errors: true` and `register`, not `failed_when: false`, which records the task as not failed (`site.yml:55`). The fallback runs `when: fleet_site_repo is failed`. The git module points `origin` at the new URL when it changes.
- **No Run lock**: `fleet-pull` holds `flock -n` on the Run lock for a whole Run, so a verb that takes it would fail at random. The verb writes `bundle.json` with an atomic rename instead. A Run reads the bundle once, at its start, so it sees the old or the new file, never half of one.

## R4. The Box's own names

- **Linux hostname**: set once by the autoinstall (`install/user-data.tmpl:1105`). cloud-init stays active on the Box (`roles/network/tasks/main.yml:14-16`), and its `update_hostname` module would set the old name again at boot. **Decision**: the `base` role writes `/etc/cloud/cloud.cfg.d/99-ha-fleet-hostname.cfg` with `preserve_hostname: true` for every Box. `fleet-ops rename` runs `hostnamectl set-hostname` and rewrites the `127.0.1.1` line in `/etc/hosts`.
- **Tailnet name**: the Box joins as `fleet-<slug>` (`roles/tailscale/tasks/main.yml:37-41`), and the CLI finds it by node name or given name (`fleet_api.go:252-262`). Headscale v0.29.8 runs in the cluster. It updates the given name from the client's hostname only while that name still looks auto-derived (`state.go:3422-3436`). **Decision**: `fleet-ops rename` runs `tailscale set --hostname=fleet-<new>`, and the CLI also renames the node through the Headscale API, so both names match whatever Headscale does. Step 4 also deletes the offline nodes named `fleet-<old>` that an earlier reinstall left.
- **Finding (both challengers)**: after step 3 the node is `fleet-<new>` while `_sites` still holds `<old>`, and `siteNodes` matches only `fleet-<slug>` (`cli/fleet_api.go:252-262`). Status, apply config and rotation would miss the Box. **Decision**: `siteNodes` also matches `fleet-<renaming_to>` while the mark is set.
- **Root key comment** `root@<slug>` (`roles/base/tasks/main.yml:68`): the key is made once. It is a comment only, and the rename leaves it.

## R5. The boot server entry

- **Finding**: the only write is the admin PUT upsert, which sets the state back to `allowed` with a new install token (`fleet.server.ts:111-150`). The next boot from the network would then reinstall the Box.
- **Decision**: a new `PATCH /api/admin/entries/<serial>` takes `{"slug": "<new>"}`, changes only `entries.slug`, rewrites `events.slug` for that serial, and records a `renamed` event. It is idempotent.

## R6. The fleet manager's stored history

- **Finding**: a complete status poll deletes `site_status` and `box_events` rows for any slug that is not in `_sites` (`src/worker/status.ts:235-236`).
- **Decision**: the status store moves every row from the old slug to the new one, in the same transaction and before it stores the poll (tables in [data-model.md](data-model.md)). It does so for each `done` or `failed` rename Request whose old slug is absent from the poll and whose new slug is present. It never deletes such rows. The move is idempotent and runs at every poll that meets the rule, so a row an old browser tab writes under the old slug later moves too.
- **Finding**: `box_events_once` is unique on `(slug, at, kind, message)`. A poll before the move would store the newest 500 events under the new slug, and a plain update would collide. Moving before storing avoids that; the move also deletes new-slug rows that duplicate an old-slug row.
- **Decision**: `rename` joins `POLL_AFTER`, so the poll and the move run right after the Request.

## R7. The public check after the apply

- **Finding**: the CLI checks a hostname through 1.1.1.1 DNS-over-HTTPS (`fleet_public.go:21`). A query for a name before it exists caches "no such name" for the zone's SOA minimum (1800 s on Cloudflare zones). On 2026-12-12 a stale delegation in 1.1.1.1 failed a domain move until its cache was purged.
- **Decision**: the rename asks for the new hostname only after the apply. The wait for 200 is at most 3 minutes, to match `rename.downtime`. On a timeout the Request fails with a rerunnable message; the Site already works at the new name for clients with a fresh resolver.

## R8. Locking and refusals

- **Finding**: the `hashtext('domain-change')` lock is taken at queue time in `enqueueDomainChange` (`src/server/fleet.server.ts:280-310`). It refuses, and it checks only `default-domain` and `site-domain`. **Decision**: renames queue through it, and its kinds list includes `rename`. The spec says "refused", to match. The CLI refuses a Site with more than one tunnel (an unfinished domain move), a new slug already in `_sites`, and a new slug that breaks `fleetSlugRe`. The fleet manager also refuses a new slug in `planned_sites`, which the CLI cannot see, both on the page and again in the worker.
- **Decision**: the CLI's `validateFleetSlug` message drops "never the client's name". The pattern stays.
