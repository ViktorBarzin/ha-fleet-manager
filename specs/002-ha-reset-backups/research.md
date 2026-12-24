# Research: Home Assistant reset, golden base and backups

Facts marked "source" were read in the Home Assistant 2026.12.2 code installed on ha1 (`/usr/src/homeassistant/homeassistant`) on 2026-12-12. Two blind challengers reviewed the first draft. R3, R4, R6, R7, R9, R10 and R11 carry their findings, and their file:line evidence is cited where it was checked.

## R1. The store: a WebDAV front on one Garage bucket, a login per Site

- **Decision**:
  - The store is one Garage app bucket `ha-fleet-backups` with `quota_gib = 10`, in infra `stacks/garage` `local.app_buckets`, namespace `ha-fleet-backups`.
  - In front of it, a Deployment in the same namespace runs `rclone serve webdav --auth-proxy /fleet-auth`. Its address is `ha-fleet-backups.viktorbarzin.me`, DNS-only through Traefik.
  - `fleet-auth` reads `{"user","pass"}` on stdin. A Site login is `site-<slug>-v<N>`, and its password is `sha256(master + ":" + slug + ":" + N)` in hex. `master` is the fleet's one secret, and `N` is the Site's login number.
  - For a match whose `<slug>:<N>` is not in the revoked list, `fleet-auth` returns an S3 backend rooted at `ha-fleet-backups/sites/<slug>`. Anything else is refused.
  - The revoked list is `local.revoked_logins` in the stack, empty until a login leaks.
  - Each Box's Home Assistant uses its `webdav` backup integration with URL `https://ha-fleet-backups.viktorbarzin.me/sites/`, its own login and `backup_path=/`.
- **Rationale**:
  - `aws_s3` refuses an endpoint whose host does not end in `amazonaws.com` (source: `aws_s3/config_flow.py:70-72`). `webdav` takes any URL, login, `backup_path` and `verify_ssl` (source: `webdav/config_flow.py:30-42`).
  - rclone's WebDAV server takes `--auth-proxy`, checked in the `docker.io/rclone/rclone:latest` help.
  - A derived login means a new Site needs no step in the store, and bumping one Site's `version` replaces only its login (`backup.own-login`).
  - Garage refuses a write past the quota with 403. DNS-only, like Forgejo, avoids Cloudflare's 100 MB request-body limit.
- **Alternatives considered**:
  - One shared login (first decision) lets any Box delete every Site's backups, and replacing it means touching every provisioned Home Assistant. Viktor changed it on 2026-12-12.
  - A bucket per Site is the step to take when per-Site quotas are needed.
  - `sftp_storage` needs a second public port. An NFS mount needs the NAS, which Boxes cannot reach.

## R2. Two more logins: golden read and admin

- **Decision**:
  - A second rclone process on path `/golden/` serves `ha-fleet-backups/golden` `--read-only`, with the same `fleet-auth`. Any valid Site login may read it.
  - A third login, `admin`, with password in Vault, reads and writes the whole bucket at path `/all/`. The CLI uses it to save the golden backup, and the worker uses it to read sizes and prune.
  - Each process sets `--baseurl` to its path, so PROPFIND hrefs match the routes.
- **Rationale**: No Box can write the golden backup, which every later Box restores. The worker and the CLI need no Garage S3 port: challenger B found that port 3900 admits only the bucket's namespace (infra `stacks/garage/main.tf:438`).

## R3. Restoring the golden backup during provisioning

- **Decision**: When onboarding has not started:
  1. Onboard the Site's admin as today, so Home Assistant is never open. This closes challenger B's finding 1: cloudflared starts before `ha_bootstrap` (`site.yml:71-85`), and the onboarding backup endpoints need no login.
  2. Read `golden/current.json` with the Site login. If it exists, download `golden/<sha256>.tar` to `/var/lib/ha-fleet/golden/` and check its sha256.
  3. Upload it with the authenticated `POST /api/backup/upload?agent_id=hassio.local`. Read `database_included` from `backup/details`, then send `backup/restore` with the golden key and `restore_database` set to match it.
  4. Treat a dropped connection as "restore started", because the Supervisor stops Core mid-call (challenger A: `hassio/backup.py:653-654`). Poll until Core answers again, for up to 45 minutes: the Supervisor may install the golden backup's Core version first. Then delete the uploaded golden backup from the local backups with `backup/delete`, so the Site's Backups page does not list it.
  5. Before `backup/restore`, wait up to 15 minutes until `ha jobs info` lists no running `home_assistant_core*` job. On a fresh Core the Supervisor's start job runs on after Core answers as running, and the Supervisor refuses a restore in that time with "Another job is running for job group home_assistant_core". sim2's first golden Reset was refused this way on 2026-12-13. The same wait comes before `http/config/configure`, which asks the Supervisor to restart Core and does not ask again after a refusal.
  6. On any failure before the restore starts, keep the fresh Home Assistant, delete the uploaded golden backup, and write `golden_skipped` with the reason (`golden.never-open`).
  7. Keep `golden.json` on the Box with the sha256 and the owner login until the mark is written, so a rerun after a crash can still sign in.
- **Rationale**: Only Home Assistant itself is restored, not add-ons (source: `backup/onboarding.py:111-114`, the same for the authenticated path). The golden backup carries config and dashboards; add-ons are out of scope.

## R4. No golden login, session or token survives

- **Decision**: After the restore, sign in with the golden owner login, then:
  1. Delete every user that is not the owner and not system-generated, including any `installer` the golden backup brought.
  2. Rename the owner to the Site admin's username with `admin_change_username`, unless it already has that name. Always set the Site's password with `admin_change_password` (source: `auth_provider_homeassistant.py:174,210`).
  3. Revoke every refresh token with `auth/delete_all_refresh_tokens`, `delete_current_token=false` (challenger A: `components/auth/__init__.py:733-755`).
  4. Create the Installer as today.
- **Rationale**:
  - Home Assistant refuses to delete the owner (source: `config/auth.py:71-74`).
  - A rename does not touch refresh tokens (challenger A: `auth/providers/homeassistant.py:325-345`).
  - Every Site uses the usernames `fleet-admin` and `installer` (infra `stacks/ha-fleet/main.tf:288,291`), so a golden made on a fleet Box would collide.
- **Known limit**: if the golden owner has 2FA, provisioning stops and says so. The golden guidance says the owner has none.

## R5. Backup settings at provisioning

- **Decision**:
  1. Delete every `webdav` entry that came with the golden backup.
  2. Add one entry through `config_entries/flow` with the store URL, the Site login and `backup_path=/`.
  3. Send `backup/config/update` with `create_backup.agent_ids=[<entry>]`, `include_database=true` and `password=<site backup key>`, plus `retention.copies=4` and a weekly schedule, `recurrence=custom_days` with `days=["sun"]`, at 02:00 site time (Viktor, 2026-12-13).
- **Rationale**: 02:00 runs before the 03:00 updates and the 03:30-04:50 reboot window. Encryption is on by default (source: `backup/config.py:208`). Retention deletes only automatic backups (source: `backup/config.py:701`).

## R6. Reset on the Box

- **Decision**: `fleet-reset.service` runs `/usr/local/sbin/fleet-reset`:
  1. Take `/run/fleet-pull.lock`, blocking, so no Run is in progress. Stop `fleet-ha-watch.timer` (`reset.no-overlap`). Write `reset_started`.
  2. If the bundle has `backup` and `/etc/ha-fleet/ha-token` works, send `backup/generate` with `agent_ids=[<store entry>]`, `include_database=true`, the Site key and the name `Pre-Reset <UTC time>`. Wait at most 15 minutes, then PROPFIND the store with the Site login for the backup's `.metadata.json`. Write `reset_backup` only when it is there, otherwise `reset_no_backup` with the reason. This closes both challengers' finding that "automatic settings" can target only the local disk being wiped.
  3. Run `virsh destroy haos` and check that `virsh domstate haos` says `shut off`. Delete `haos.qcow2`, `/var/lib/ha-fleet/ha-provisioned`, `/etc/ha-fleet/ha-token` and `golden.json`. Remove the old host key with `ssh-keygen -R '[192.168.100.10]:22222'`, for root and fleet: every caller uses `accept-new`, which refuses a changed key (checked: `tools/ha-bootstrap:301`, `tools/fleet-ops:52`). Write `reset_wiped`.
  4. Run the playbook under the held lock with `fleet-pull --locked`, a new flag that skips its own `flock -n`. Then start `fleet-ha-watch.timer` again and release the lock.
- **Rationale**: Without the lock, a timer Run already past the haos role would wait 45 minutes on a VM with no disk. A Run or the watch could also start the old VM between the destroy and the delete (both challengers).

## R7. Two ways to start a Reset

- **Decision**:
  - **Fleet manager**: Request kind `reset` runs `homelab fleet reset <slug>`. The CLI sends the bundle's new fields as JSON on stdin to `sudo -n /usr/local/sbin/fleet-ops reset`. `fleet-ops-ssh` and the sudoers entry add the verb `reset`; today they allow only run, status, tunnel and history (checked: `tools/fleet-ops-ssh:8`, `roles/base/tasks/main.yml:22-23,77`). fleet-ops answers `reset already running` while `systemctl is-active fleet-reset` is active or the lock is held. Otherwise it merges the fields and runs `systemctl start --no-block fleet-reset`.
  - **Home Assistant**: `fleet-reset-listen` listens only on `192.168.100.1:8124`. It takes `POST /reset` with header `X-Fleet-Reset-Token`, compares it with `hmac.compare_digest`, and applies the same running check.
- **Accepted limit**: any Home Assistant user can call the script through the API (Viktor, 2026-12-12).

## R8. The Reset button in Home Assistant

- **Decision**: At provisioning:
  1. Write `packages/ha_fleet.yaml` with `rest_command.ha_fleet_reset`, its token taken from `secrets.yaml` key `ha_fleet_reset_token`, and a script that calls it.
  2. Make `configuration.yaml` load `packages/`, only when it does not already.
  3. Create an admin-only dashboard "Fleet" (`require_admin`) with a button that asks for confirmation.
  4. Restart Core once.
- **Rationale**: `rest_command` exists only in YAML. A person can remove it later, and nothing puts it back.

## R9. Config export

- **Decision**: `fleet-config-export.timer` runs at 01:30 site time:
  1. `tar` the config directory over the HAOS shell, leaving out `home-assistant_v2.db*`, `*.log*`, `backups/`, `tts/`, `deps/`, `.storage/auth`, `.storage/auth_provider.*`, `.storage/auth_module.*`, `.storage/backup` and `secrets.yaml`.
  2. Unpack it into `ha-config/` of the clone `/var/lib/ha-fleet/site-export`.
  3. Commit only when something changed, then `pull --rebase` and push with the Site deploy key, retrying once.
  4. Write `config_export_failed` with the reason on failure.
- **Rationale**: `.storage/backup` holds the Site key in plain text, and `auth_module.*` holds 2FA secrets (challenger A: `backup/config.py:666`). Integration logins in `core.config_entries` stay in, as Viktor accepted. The store login among them reaches only that Site's folder.

## R10. Pruning and alerts

- **Decision**: Every 10 minutes the worker lists `/all/sites/` with the admin login:
  1. Delete weekly backups beyond the 4 newest per Site, whichever instance made them. Home Assistant's own retention counts only the current instance (challenger A: `backup/manager.py:860-872`).
  2. Delete pre-Reset backups older than 30 days.
  3. Store each Site's newest backup time and bytes, and the total, in `backup_status`.
  4. The web app's `/metrics`, which is scraped (challenger B: `up{namespace="ha-fleet"}=1`), gives:
     - `ha_fleet_backup_store_bytes` and `ha_fleet_backup_store_quota_bytes`
     - `ha_fleet_site_backup_newest_seconds{site}` for every provisioned Site, with its provisioning time when it has no backup
     - `ha_fleet_backup_status_read_seconds`
  5. PrometheusRules: `HAFleetBackupStoreNearFull` above 80%, `HAFleetSiteBackupStale` after 8 days, and `HAFleetBackupStatusStale` when the worker has not read the store for 1 h.
- **Rationale**: Without the extra series and the third rule, a Site without backups, or a stopped worker, would go unnoticed (challenger B).

## R11. Secrets and Vault paths

- **Decision**:
  - `stacks/ha-fleet-backups` writes `secret/ha-fleet-backups` with `url`, `master` and `admin_password`. That path is not under `secret/ha-fleet/`, so CI can apply the stack: the CI role cannot write `secret/ha-fleet/*` (memory #20300).
  - `stacks/ha-fleet` reads `master`. For each Site it makes `backup_key` and `reset_token`, and takes `store_login_version` from the Site entry (default 1). It computes `store_username` and `store_password` with the same sha256, and writes them and `backup_key` to both `secret/ha-fleet/<slug>` and `secret/ha-fleet-login/<slug>`. The second path is the one the web reveal reads (challenger B: `vault/ha_fleet.tf:1-20`).
  - To replace a leaked login: bump that Site's version, add `<slug>:<old N>` to `revoked_logins`, apply both stacks, then set the new login in that Site's Home Assistant by hand, or Reset it.
  - `buildFleetBundle` adds `reset_token` and `backup` with url, username, password and key. `homelab fleet reset` sends the same fields.
  - fleet-boot keeps the bundle as an open record, so it needs no change (`src/routes/api/admin/entries/$serial.ts:25`).

## R12. Saving the golden backup

- **Decision**: `homelab fleet golden save <file>` runs on the devvm (Viktor, 2026-12-12):
  1. It asks for the key and the owner login on the terminal, or reads them as JSON on stdin.
  2. It refuses a tar without `backup.json`.
  3. It uploads `golden/<sha256>.tar` with the admin login, then writes `golden/current.json` with `{"sha256","key","owner_username","owner_password","saved_at","saved_by"}`.
  4. It writes the same fields to Vault `secret/ha-fleet/_golden`.
  5. Old golden files stay, so a Box mid-provisioning still finds its file.
  6. The fleet manager's `/base` page reads `golden/current.json` through the worker's status poll and shows sha256, size, made, saved and by whom.
- **Rationale**: No secrets in the app database, no Cloudflare upload limit, and no new table written by the web app. The constitution stays as it is.
- **Note**: `current.json` holds the golden key and owner login, readable with any Site login. They open only the golden backup, which every Box restores anyway, and R4 renames the owner and revokes its tokens on every Box.

## R13. The export commits every night (2026-12-24)

- **Decision**: `fleet-config-export` writes the UTC time of the run to `last-export` at the repo root, outside `ha-config/`, before it stages, so every night makes one commit (`config.nightly-commit`). The worker reads the newest commit that touched `last-export` (Forgejo `GET /repos/ha-fleet/site-<slug>/commits?path=last-export&limit=1`), so commits from `stacks/ha-fleet` to `site.yml` do not count as an export.
- **Rationale**: The export committed only on a change, so a quiet night and a dead export looked the same. On 21 December 2026 no export arrived (the Site's address was banned by CrowdSec) and nothing noticed.
- **Alternatives considered**: A success Box event: it travels by `fleet-report`, the path that the same ban cut. Reading the Box's own state over SSH: offline Boxes then look stale for a second reason, and it adds a CLI field for one value.

## R14. Mirrors: Forgejo push mirrors made by the CLI (2026-12-24)

- **Decision**: `homelab fleet mirror <slug>|--all` does, for each repo, in order and safe to rerun:
  1. GitHub `GET /repos/ViktorBarzin/<name>`; if missing, `POST /user/repos` with `private: true`; if public, `PATCH` it to private (`mirror.private`).
  2. Forgejo `GET /repos/<owner>/<name>/push_mirrors`; if none has `remote_address` `https://github.com/ViktorBarzin/<name>.git`, `POST` one with `remote_username` ViktorBarzin, the token as `remote_password`, `interval` `8h0m0s` and `sync_on_commit` true, as infra `scripts/offinfra-onboard:134-144` does.
  3. `POST .../push_mirrors-sync`.
  `--all` covers `ha-fleet/fleet`, `viktor/fleet-boot` and every Site repo in `_sites`. `--check` only reads and prints, per repo, the GitHub copy, `last_update` and `last_error`, plus the newest `last-export` commit for Site repos.
- **Rationale**: Neither Forgejo provider in infra (svalabs/forgejo 1.7.x, go-gitea/gitea 0.8.1) has a push-mirror resource. The CLI already owns every fleet change and runs on the devvm and in the worker. GitHub `POST /user/repos` takes a fine-grained token with Administration and Repository creation write; Forgejo pushes with Contents write.
- **Alternatives considered**: a worker loop and an infra CI cron (Viktor chose the CLI step on 2026-12-24); a restapi Terraform provider in `stacks/ha-fleet`, which would put the GitHub token into that stack's state.

## R15. Where the token lives and who reaches fleet-boot (2026-12-24)

- **Decision**: The fleet's fine-grained token (All repositories; Administration, Repository creation and Contents write; no expiry, Viktor's choice) is Vault `secret/ha-fleet/_github` `token`. The fleet's Vault role already reads `secret/ha-fleet/*`, so the worker needs no policy change. `stacks/forgejo-acl` adds `forgejo_collaborator` ha-fleet-bot, permission admin, on `viktor/fleet-boot` only.
- **Rationale**: Fleet-wide keys start with `_` under `secret/ha-fleet/`. Forgejo answers `user should be an owner or a collaborator with admin write of a repository` to a non-admin reading push mirrors (checked 2026-12-24). The bot's token already has `write:repository`.
- **Alternatives considered**: Viktor's main token (`secret/viktor#github_pat`), shared by 62 mirrors, would sit in the worker. Moving fleet-boot into the org changes Cloud's build source.

## R16. Rename and remove (2026-12-24)

- **Decision**: `fleet rename` gains steps after the Forgejo repo rename: GitHub `PATCH /repos/ViktorBarzin/<old>` `name: <new>` (skipped when `<new>` exists), then delete the push mirror whose address names `<old>` and run the mirror step for `<new>`. `fleet remove` first `PATCH`es the GitHub copy to `archived: true`, then destroys the Forgejo repo as today. A GitHub failure in either is a warning; the verb goes on.
- **Rationale**: GitHub redirects a renamed repo, but a push mirror that names the old address breaks once a new repo takes that name. Archiving keeps the last config of a removed Site (`mirror.kept-on-remove`).

## R17. Alerts that reach a person (2026-12-24)

- **Decision**: Three rules join group "HA fleet manager" in infra `stacks/monitoring` `prometheus_chart_values.tpl`, all `severity: warning`:
  - `HAFleetBackupUploadRefused`: `sum(increase(traefik_router_requests_total{router=~"ha-fleet-backups-.*-sites@kubernetes",method="PUT",code!~"2.."}[1h])) >= 1`, no `for`.
  - `HAFleetConfigExportStale`: `time() - max by (site) (ha_fleet_site_config_export_seconds) > 48*3600` for 30 m.
  - `HAFleetRepoMirrorBroken`: `time() - max by (repo) (ha_fleet_repo_mirror_ok_seconds) > 24*3600` for 30 m.
  Viktor's notify settings get `groups: {"HA fleet manager": [slack]}`, set on the notify page, so every rule in the group, old and new, reaches him (`alert.reaches-viktor`).
- **Rationale**: Traefik's counter has method and code per router; over 22 to 24 December it showed the refused PUTs as 403 and no other PUT failure. A whole-group setting covers rules added later. The notify adapter's `#alerts` fallback covers only critical and security alerts (`stacks/notify/files/adapter.py:317-320`), so before this no HA fleet warning reached anyone.
- **Alternatives considered**: a Loki rule on the bouncer's block lines per address (Viktor chose the fleet-wide rule); raising the rules to critical.
