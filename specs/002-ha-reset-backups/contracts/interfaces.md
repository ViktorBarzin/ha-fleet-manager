# Interfaces: Home Assistant reset, golden base and backups

## `homelab fleet reset <slug>` (infra `cli/fleet_reset.go`)

- Reads `secret/ha-fleet/<slug>`, `secret/ha-fleet/_backup_store` and `secret/ha-fleet/_golden`.
- Sends the bundle fields of `data-model.md` as one JSON object on stdin to `ssh fleet@<box> sudo -n /usr/local/sbin/fleet-ops reset`.
- Prints `{"slug":"<slug>","started":true}` and exits 0, or names the failure and exits 1: offline, `reset already running`, a Vault key missing.

## `homelab fleet golden save <file>` (infra `cli/fleet_golden.go`)

- Stdin: `{"key":"…","owner_username":"…","owner_password":"…"}`.
- Refuses a file that is not a Home Assistant backup (no `backup.json` in the tar) with exit 1.
- Uploads `golden/<sha256>.tar`, then writes `golden/current.json`, then Vault `secret/ha-fleet/_golden`, in that order.
- Prints `{"sha256":"…","size_bytes":N,"saved_at":"…"}`.

## `fleet-ops reset` (ha-fleet/fleet `tools/fleet-ops`)

- Stdin: the bundle fields as JSON. Only the keys `reset_token`, `backup` and `golden` are merged into `/etc/ha-fleet/bundle.json`, which stays 0600.
- Starts `fleet-reset.service` and does not wait.
- Prints `{"started":true}`, or `{"started":false,"reason":"reset already running"}` while the lock is held.

## Reset listener (ha-fleet/fleet `tools/fleet-reset-listen`)

- Listens on `192.168.100.1:8124` only.
- `POST /reset` with header `X-Fleet-Reset-Token: <token>`:
  - `202 {"started":true}` when the token matches.
  - `409 {"started":false,"reason":"reset already running"}`.
  - `403` when the token is wrong or the bundle has no `reset_token`.
- Every other path or method answers `404`.

## Request kinds (this repo, `src/lib/fleet.ts`)

- `reset`: `slug` is a known Site; `args` is `{}`.
- `golden`: `slug` is null; `args` is `{"upload_id": "<uuid>"}`, and the upload must exist with `saved_at` null.

The worker parses both again before it runs them (constitution).

## Fleet manager pages

- **Site page**:
  - A Reset button opens a dialog that needs the slug typed. A queued or running Reset shows its states from `data-model.md`. The page refreshes the Box's history every 30 s while the Reset is running.
  - Show logins also reveals the backup settings: store URL, `fleet` login and the Site's backup key.
- **Base page** (`/base`): the current golden backup (sha256, size, made, uploaded by), an upload form (file, key, owner username, owner password), and the error of a refused upload.

## Metrics (web app `/metrics`)

- `ha_fleet_backup_store_bytes`
- `ha_fleet_backup_store_quota_bytes`
- `ha_fleet_site_backup_newest_seconds{site}`, as a Unix time, for provisioned Sites only.

## Alerts (infra `stacks/ha-fleet-manager`)

- `HaFleetBackupStoreNearFull`: `ha_fleet_backup_store_bytes / ha_fleet_backup_store_quota_bytes > 0.8` for 30 m.
- `HaFleetSiteBackupStale`: `time() - ha_fleet_site_backup_newest_seconds > 36*3600` for 30 m.
