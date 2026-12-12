# Data model: Home Assistant reset, golden base and backups

## Fleet manager database (this repo)

### `golden_uploads` (new; the web app writes it)

| column | type | rule |
|---|---|---|
| id | uuid | primary key |
| file | bytea | the backup `.tar`, at most 100 MiB (`golden.upload`) |
| sha256 | text | computed on upload |
| size_bytes | bigint | |
| key | text, nullable | the backup's key; the worker sets it to null after `golden save` |
| owner_username | text | the golden Home Assistant's owner login |
| owner_password | text, nullable | null after `golden save` |
| uploaded_by | text | the Fleet admin's username |
| uploaded_at | timestamptz | |
| saved_at | timestamptz, nullable | set by the worker when the store has it; the newest saved row is the current golden backup |
| error | text, nullable | why `golden save` refused it |

The worker clears `file` too once `saved_at` is set, so the store holds the only copy.

### `backup_status` (new; the worker writes it)

| column | type | rule |
|---|---|---|
| slug | text | primary key; `_store` holds the totals |
| newest_at | timestamptz, nullable | the newest object under `sites/<slug>/` |
| bytes | bigint | the bytes under `sites/<slug>/`, or the bucket's for `_store` |
| quota_bytes | bigint, nullable | only for `_store` |
| read_at | timestamptz | |

### `requests.kind` (existing column): new kinds

| kind | slug | args | CLI |
|---|---|---|---|
| `reset` | the Site | `{}` | `homelab fleet reset <slug>` |
| `golden` | null | `{ "upload_id": uuid }` | `homelab fleet golden save <file>`, key and login on stdin |

## Vault

| path | keys | written by | read by |
|---|---|---|---|
| `secret/ha-fleet/<slug>` | adds `backup_key`, `reset_token` | `stacks/ha-fleet` | CLI (bundle, reset), web reveal (`backup.settings-shown`) |
| `secret/ha-fleet/_backup_store` | `url`, `fleet_username`, `fleet_password`, `golden_username`, `golden_password` | `stacks/ha-fleet-backups` | CLI, web reveal |
| `secret/ha-fleet/_golden` | `sha256`, `key`, `owner_username`, `owner_password`, `saved_at` | CLI `golden save` | CLI |
| `secret/garage-apps/ha-fleet-backups` | S3 env | `stacks/garage` | worker (store size, golden upload) |

## Bundle (`/etc/ha-fleet/bundle.json`): new fields

```json
{
  "reset_token": "<secret>",
  "backup": { "url": "https://ha-fleet-backups.viktorbarzin.me/sites", "username": "fleet", "password": "<secret>", "path": "/<slug>", "key": "<secret>" },
  "golden": { "url": "https://ha-fleet-backups.viktorbarzin.me/golden", "username": "golden", "password": "<secret>" }
}
```

`golden` is absent when no golden backup is saved; provisioning then starts from a fresh Home Assistant (`golden.base-of-provisioning`).

## Backup store layout (bucket `ha-fleet-backups`)

```text
sites/<slug>/<Home Assistant backup files>   # the fleet login: read, write
golden/<sha256>.tar                          # the golden login: read only
golden/current.json                          # {"sha256","key","owner_username","owner_password","saved_at"}
```

## Box files

| path | meaning |
|---|---|
| `/var/lib/ha-fleet/ha-provisioned` | provisioning is complete (exists today) |
| `/run/ha-fleet-reset.lock` | a Reset is running (`reset.one-at-a-time`) |
| `/var/lib/ha-fleet/site-export/` | the config export's clone of the Site repo |
| `/var/lib/ha-fleet/golden/<sha256>.tar` | the golden backup, downloaded for one provisioning, deleted after |

## Box events (new kinds)

| kind | when | fields |
|---|---|---|
| `reset_started` | `fleet-reset` begins | `by`: `fleet-manager` or `home-assistant` |
| `reset_backup` | the pre-Reset backup is in the store | `backup_id` |
| `reset_no_backup` | no pre-Reset backup | `reason` |
| `reset_wiped` | the VM disk is deleted | |
| `provisioned` | `ha-bootstrap` wrote the mark | `golden_sha256` or null |
| `provision_failed` | `ha-bootstrap` failed before the mark | `reason` |
| `config_export_failed` | the nightly export failed | `reason` |

## Reset states (shown on the Site page)

```text
queued -> started -> backup made | no backup -> wiped -> provisioned
                                             \-> provision failed
```
