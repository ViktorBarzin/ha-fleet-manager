# Research: Home Assistant reset, golden base and backups

Facts marked "source" were read in the Home Assistant 2026.12.2 code installed on ha1 (`/usr/src/homeassistant/homeassistant`), on 2026-12-12.

## R1. Where backups go: a WebDAV front on a Garage bucket

- **Decision**: One Garage app bucket `ha-fleet-backups` with `quota_gib = 10` (infra `stacks/garage` `local.app_buckets`). An `rclone serve webdav` Deployment in front of it. Its address is `ha-fleet-backups.viktorbarzin.me`, DNS-only through Traefik. Each Box adds Home Assistant's `webdav` backup integration with `backup_path = /sites/<slug>`.
- **Rationale**: `aws_s3` refuses an endpoint whose host does not end in `amazonaws.com` (source: `aws_s3/config_flow.py:70-72`). `webdav` takes any URL, a login, `backup_path` (default `/`) and `verify_ssl` (source: `webdav/config_flow.py:30-42`). Garage refuses a write past its quota with 403, which makes the 10 GiB a hard limit. The name is DNS-only, as Forgejo is, so Cloudflare's 100 MB request-body limit does not apply to a large backup.
- **Alternatives considered**: `sftp_storage` needs a public TCP port beside 443. A Supervisor NFS or CIFS mount needs the NAS, which a Box cannot reach (`tag:fleet` has no outbound tailnet rule). SFTPGo or Nextcloud would mean a new stateful service when Garage already holds quotas.

## R2. Who reaches what in the store

- **Decision**: rclone serves two logins from one pod:
  - `fleet` reads and writes `/sites/**`, and is in every Box's bundle.
  - `golden` reads only `/golden/**`, and is in every bundle too.
  - The worker writes `/golden/**` with the bucket's own S3 key from Vault `secret/garage-apps/ha-fleet-backups`.
  - rclone runs as two `serve webdav` processes, because one process has one tree: one is filtered to `sites/`, the other is `--read-only` on `golden/`. Traefik routes them by path prefix.
- **Rationale**: Viktor accepted one shared login for backups. A Box that could also write the golden backup could change every later Box's Home Assistant, so no Box can write it.
- **Alternatives considered**: A bucket and key per Site was declined by Viktor.

## R3. Restoring the golden backup during provisioning

- **Decision**: When onboarding has not started and the bundle names a golden store, `ha-bootstrap` takes these steps:
  1. Read `/golden/current.json` for the sha256, the key and the owner login.
  2. Download the `.tar` to the host, check its sha256, and upload it with `POST /api/onboarding/backup/upload?agent_id=hassio.local`.
  3. Restore it with `POST /api/onboarding/backup/restore` and the golden key.
  4. Wait for Core, then sign in with the golden owner login.
- **Rationale**: These onboarding endpoints exist (source: `backup/onboarding.py:66,85,131`) and need no login before onboarding. The sha256 check stops a changed file from being restored.
- **Alternatives considered**: Building the base in code was declined; Viktor chose a golden backup made in the UI.

## R4. No golden login survives

- **Decision**: After the restore, `ha-bootstrap` takes these steps:
  1. Rename the golden owner to the Site's admin username and set the Site's password, with `config/auth_provider/homeassistant/admin_change_username` and `admin_change_password` (source: `auth_provider_homeassistant.py:174,210`).
  2. Delete every other user that is not system-generated, except the Installer.
  3. Create the Installer as today.
- **Rationale**: Home Assistant refuses to delete the owner (source: `config/auth.py:71-74`). Deleting a user revokes its tokens. Renaming keeps the owner flag on the Site's admin.

## R5. Backup settings set at provisioning

- **Decision**: `ha-bootstrap` takes these steps:
  1. Delete any `webdav` config entry that came with the golden backup.
  2. Add one entry for the Site through a `config_entries/flow`, with the store URL, the `fleet` login and `backup_path=/sites/<slug>`.
  3. Send `backup/config/update` with `create_backup.agent_ids=[<that entry>]`, `include_database=true` and `password=<site backup key>`, plus `retention.copies=7` and a daily schedule at 02:00 site time.
- **Rationale**: 02:00 comes before the nightly updates at 03:00 and the reboot window at 03:30-04:50. Retention of automatic backups is Home Assistant's own, so manual backups stay (`backup.keeps-seven`).

## R6. Reset on the Box

- **Decision**: The new unit `fleet-reset.service` runs `/usr/local/sbin/fleet-reset`. It holds `flock /run/ha-fleet-reset.lock` and takes these steps:
  1. Write the Box event `reset_started`.
  2. If `/etc/ha-fleet/ha-token` works, send `backup/generate_with_automatic_settings` and wait at most 15 minutes for the backup to finish. Write `reset_backup` or `reset_no_backup` with the reason.
  3. `virsh destroy haos`, then delete `haos.qcow2`, `/var/lib/ha-fleet/ha-provisioned` and `/etc/ha-fleet/ha-token`. Write `reset_wiped`.
  4. `systemctl start fleet-pull`. The haos role makes a new disk, and `ha_bootstrap` provisions it.
- `ha-bootstrap` writes the Box event `provisioned`, or `provision_failed` with the reason.
- **Rationale**: This reuses today's paths: a new disk deletes the mark, and the next Run provisions. The automatic settings respect where the person sends backups today.

## R7. Two ways to start a Reset

- **Decision**:
  - **Fleet manager**: Request kind `reset` runs `homelab fleet reset <slug>`. The CLI reads the Site's Vault entry and builds the bundle's new fields. It sends them as JSON on stdin to `sudo -n /usr/local/sbin/fleet-ops reset`. fleet-ops merges them into `/etc/ha-fleet/bundle.json` and starts `fleet-reset.service` without waiting.
  - **Home Assistant**: `fleet-reset-listen` listens only on `192.168.100.1:8124`, the host-only address. It takes `POST /reset` with header `X-Fleet-Reset-Token`, compares the token with `hmac.compare_digest` against the bundle's `reset_token`, and starts `fleet-reset.service`.
- **Rationale**: The fleet-ops stdin pattern already carries tunnel tokens. The host accepts all traffic from `virbr-fleet` (`roles/firewall/templates/nftables.conf.j2:103`), and the address is not on the Site network.
- **Known limit**: Home Assistant has no per-user permission on actions. The button shows only on an admin-only dashboard (`require_admin`), but a non-admin user with an API token could still run the script. Viktor should know this before the build.

## R8. The Reset button in Home Assistant

- **Decision**: At provisioning, `ha-bootstrap` takes these steps:
  1. Writes `packages/ha_fleet.yaml` with a `rest_command.ha_fleet_reset` (URL and token header from `secrets.yaml` key `ha_fleet_reset_token`) and a script that calls it.
  2. Makes sure `configuration.yaml` loads `packages/` with `homeassistant: packages: !include_dir_named packages`, added only when it is missing.
  3. Creates an admin-only dashboard "Fleet" with a button that asks for confirmation.
  4. Restarts Core once.
- **Rationale**: `rest_command` exists only in YAML. A person can delete any of it later, and nothing puts it back (`provision.no-touch-after`).

## R9. Config export

- **Decision**: The timer `fleet-config-export.timer` runs at 01:30 site time:
  1. Over the HAOS shell, `tar` the config directory, leaving out `home-assistant_v2.db*`, `*.log*`, `backups/`, `tts/`, `deps/`, `.storage/auth` and `.storage/auth_provider.homeassistant`.
  2. Unpack it into `ha-config/` of a separate clone `/var/lib/ha-fleet/site-export`.
  3. Commit only when something changed, then `pull --rebase` and push with the Site's read-write deploy key, retrying once.
  4. Write `config_export_failed` with the reason on failure.
- **Rationale**: It only reads Home Assistant. The deploy key is already read-write (infra `stacks/ha-fleet/main.tf:157`). A separate clone keeps fleet-pull's `--force` checkout untouched.

## R10. Alerts

- **Decision**: The worker's 10-minute status poll also reads the bucket's size through the S3 API, and the newest object time under each `sites/<slug>/`. It stores them in `backup_status`. The web app's `/metrics` gives these from that table:
  - `ha_fleet_backup_store_bytes`
  - `ha_fleet_backup_store_quota_bytes`
  - `ha_fleet_site_backup_newest_seconds{site}`, for provisioned Sites only.
  - Infra `stacks/ha-fleet-manager` adds two PrometheusRules: `HaFleetBackupStoreNearFull` above 80% and `HaFleetSiteBackupStale` above 36 h.
- **Rationale**: Garage's `/metrics` is not used by any alert today, and it has no per-prefix size. The worker already holds Vault and polls every 10 minutes.

## R11. How the new secrets reach a Box

- **Decision**: `stacks/ha-fleet` adds `backup_key` (32 random bytes, base64) and `reset_token` to each Site's Vault entry. `stacks/ha-fleet-backups` writes the store's URL and both logins to `secret/ha-fleet/_backup_store`. `buildFleetBundle` adds `backup` and `golden` and `reset_token`, and `homelab fleet reset` sends the same fields. fleet-boot keeps the bundle as an open record, so it needs no change (`src/routes/api/admin/entries/$serial.ts:25`).
- **Rationale**: New Boxes get the fields at arm time, existing Boxes at their first fleet manager Reset. A Box without them runs the listener closed and the Reset without a pre-Reset backup into the store.
- **Note**: CI cannot write the fleet's Vault paths, so `stacks/ha-fleet-backups` is applied from an admin checkout, as `cloudflared` is.

## R12. Golden upload path

- **Decision**: The fleet manager's base page uploads the `.tar`, its key, and the golden owner's username and password into a new table `golden_uploads`, then queues Request `golden <id>`. The worker writes the file to a temporary file and runs `homelab fleet golden save <file>`, with the key and login as JSON on stdin. The CLI checks the file is a Home Assistant backup, uploads it to `golden/<sha256>.tar`, then writes `golden/current.json` and Vault `secret/ha-fleet/_golden`. The worker then clears the key and password in the row and keeps the metadata.
- **Rationale**: A golden backup changes later provisioning, so it goes through a Request (constitution). The secrets never reach argv.
