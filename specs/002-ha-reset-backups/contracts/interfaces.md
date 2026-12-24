# Interfaces: Home Assistant reset, golden base and backups

## `homelab fleet reset <slug>` (infra `cli/fleet_reset.go`)

- Reads `secret/ha-fleet/<slug>` and `secret/ha-fleet-backups`.
- Sends `{"reset_token", "backup"}` (see `data-model.md`) as one JSON object on stdin to `ssh fleet@<box> sudo -n /usr/local/sbin/fleet-ops reset`.
- Prints `{"slug":"<slug>","started":true}` and exits 0, or names the failure and exits 1: offline, `reset already running`, a Vault key missing.
- The fleet manager keeps a `reset` Request queued while the Box is offline, and runs it once the status poll sees the Box online.

## `homelab fleet golden save <file>` (infra `cli/fleet_golden.go`)

- Asks for the key, owner username and owner password on the terminal, or reads `{"key","owner_username","owner_password"}` on stdin.
- Refuses a tar without `backup.json` with exit 1.
- Uploads `golden/<sha256>.tar`, then `golden/current.json`, then writes Vault `secret/ha-fleet/_golden`, in that order.
- Prints `{"sha256":"…","size_bytes":N,"saved_at":"…"}`.

## `fleet-ops reset` (ha-fleet/fleet `tools/fleet-ops`, `tools/fleet-ops-ssh`, sudoers)

- Stdin: JSON. Only `reset_token` and `backup` are merged into `/etc/ha-fleet/bundle.json`, which stays 0600.
- When `fleet-reset` is active or `/run/fleet-pull.lock` is held by a Reset, prints `{"started":false,"reason":"reset already running"}`.
- Otherwise starts `fleet-reset.service` without waiting and prints `{"started":true}`.
- `fleet-ops-ssh` accepts `sudo -n /usr/local/sbin/fleet-ops reset`, and the sudoers entry allows it.

## `fleet-pull --locked` (ha-fleet/fleet `install/box/fleet-pull`)

Runs the playbook without taking `/run/fleet-pull.lock`; only `fleet-reset` calls it, while it holds the lock. Changing `install/box/fleet-pull` means changing both install template copies.

## Reset listener (ha-fleet/fleet `tools/fleet-reset-listen`)

- Listens on `192.168.100.1:8124` only.
- `POST /reset` with header `X-Fleet-Reset-Token: <token>` answers:
  - `202 {"started":true}`
  - `409 {"started":false,"reason":"reset already running"}`
  - `403` for a wrong token, or when the bundle has no `reset_token`.
- Every other path or method answers `404`.

## Store front (infra `stacks/ha-fleet-backups`)

| path | login | access |
|---|---|---|
| `/sites/` | `site-<slug>-v<N>` | read and write `sites/<slug>/` |
| `/golden/` | any valid Site login | read `golden/` |
| `/all/` | `admin` | read and write the bucket |

`fleet-auth` follows rclone's auth-proxy protocol. Input on stdin is `{"user","pass"}`. Its output is an S3 backend config with `_root`, or exit 1 to refuse.

## Request kind (this repo, `src/lib/fleet.ts`)

`reset`: `slug` is a known Site, and `args` is `{}`. The worker parses it again before it runs it.

## Fleet manager pages

- **Site page**:
  - A Reset button opens a dialog that needs the slug typed.
  - A queued or running Reset shows its states from `data-model.md`. The page refreshes the Box's history every 30 s while it runs.
  - Show logins also reveals the store URL, the Site's store login and the Site's backup key.
- **Base page** (`/base`): the current golden backup: sha256, size, made, saved and by whom. It also shows the `homelab fleet golden save` command to replace it.

## Metrics (web app `/metrics`)

- `ha_fleet_backup_store_bytes`
- `ha_fleet_backup_store_quota_bytes`
- `ha_fleet_site_backup_newest_seconds{site}`: a Unix time for every provisioned Site, or its provisioning time when it has no backup.
- `ha_fleet_backup_status_read_seconds`: when the worker last read the store.
- `ha_fleet_repo_mirror_ok_seconds{repo}`: `repo_status.mirror_ok_at`, 0 when the repo has no GitHub copy or never synced.
- `ha_fleet_site_config_export_seconds{site}`: `repo_status.export_at` for every provisioned Site, or its provisioning time when it has none.

## Alerts (infra `stacks/monitoring`, group "HA fleet manager")

| alert | condition |
|---|---|
| `HAFleetBackupStoreNearFull` | `ha_fleet_backup_store_bytes / ha_fleet_backup_store_quota_bytes > 0.8` for 30 m |
| `HAFleetSiteBackupStale` | `time() - ha_fleet_site_backup_newest_seconds > 8*24*3600` for 30 m |
| `HAFleetBackupStatusStale` | `time() - ha_fleet_backup_status_read_seconds > 3600` |
| `HAFleetBackupUploadRefused` | any PUT to the store's `/sites/` route answered other than 2xx in the last hour (R17) |
| `HAFleetConfigExportStale` | `time() - ha_fleet_site_config_export_seconds > 48*3600` for 30 m |
| `HAFleetRepoMirrorBroken` | `time() - ha_fleet_repo_mirror_ok_seconds > 24*3600` for 30 m |

Viktor receives the whole group on Slack through his notify settings (`alert.reaches-viktor`).

## `homelab fleet mirror` (infra `cli/fleet_mirror.go`, 2026-12-24)

- `homelab fleet mirror <slug>`: makes or fixes the GitHub copy of `ha-fleet/site-<slug>` (R14). Prints one line per step and `mirror: ok` or `mirror: missing (<reason>)`; exits 0 when the copy is in place, 1 otherwise.
- `homelab fleet mirror --all`: the same for `ha-fleet/fleet`, `viktor/fleet-boot` and every Site repo.
- `--check --json` (with a slug or `--all`): reads only; prints `[{"repo","slug","github","last_update","last_error","export_at"}]`. The worker runs `homelab fleet mirror --all --check --json` with each status poll.
- The token comes from Vault `secret/ha-fleet/_github`, never from argv or env.
- `add` runs the mirror step after the stack apply and prints `warning: mirror missing (<reason>); run homelab fleet mirror <slug>` on failure, keeping exit 0. `rename` and `remove` follow R16.
