# Data model: Home Assistant reset, golden base and backups

## Fleet manager database (this repo)

### `backup_status` (new; the worker writes it)

| column | type | rule |
|---|---|---|
| slug | text | primary key; `_store` holds the totals, `_golden` the current golden backup |
| newest_at | timestamptz, nullable | the newest backup under `sites/<slug>/` |
| bytes | bigint | the bytes under `sites/<slug>/`, or the bucket's for `_store`, or the golden file's for `_golden` |
| quota_bytes | bigint, nullable | only for `_store` |
| golden | jsonb, nullable | only for `_golden`: `sha256`, `made_at`, `saved_at`, `saved_by`, with no key and no login (`jsonb` helper) |
| read_at | timestamptz | |

The web app writes no new table, so the constitution is unchanged.

### `requests.kind` (existing column): new kind

| kind | slug | args | CLI |
|---|---|---|---|
| `reset` | the Site | `{}` | `homelab fleet reset <slug>` |

### `repo_status` (new 2026-12-24; the worker writes it)

| column | type | rule |
|---|---|---|
| repo | text | primary key, `<owner>/<name>` on Forgejo |
| slug | text, nullable | the Site, for Site repos |
| github | text, nullable | the GitHub copy's `owner/name`; null when there is none |
| mirror_ok_at | timestamptz, nullable | the last push mirror sync with no error; kept from the row before when the newest sync failed |
| last_error | text, nullable | Forgejo's `last_error` of the newest sync |
| export_at | timestamptz, nullable | Site repos only: the newest commit that touched `last-export` |
| read_at | timestamptz | |

A rename moves the row with the Site's other rows. The web app only reads it.

## Vault

| path | keys | written by | read by |
|---|---|---|---|
| `secret/ha-fleet-backups` | `url`, `master`, `admin_password` | `stacks/ha-fleet-backups` (CI may apply it) | `stacks/ha-fleet`, CLI, worker |
| `secret/ha-fleet/<slug>` | adds `backup_key`, `reset_token`, `store_username`, `store_password` | `stacks/ha-fleet` | CLI (bundle, reset) |
| `secret/ha-fleet-login/<slug>` | adds `backup_key`, `store_username`, `store_password` | `stacks/ha-fleet` | web reveal (`backup.settings-shown`) |
| `secret/ha-fleet/_github` | `token` (fine-grained, no expiry) | an admin, from Viktor's secret prompt | CLI `fleet mirror`, `add`, `rename`, `remove` |
| `secret/ha-fleet/_golden` | `sha256`, `key`, `owner_username`, `owner_password`, `saved_at`, `saved_by` | CLI `golden save` | Fleet admins |

`_sites` entries gain an optional `store_login_version`, default 1.

## Bundle (`/etc/ha-fleet/bundle.json`): new fields

```json
{
  "reset_token": "<secret>",
  "backup": {
    "url": "https://ha-fleet-backups.viktorbarzin.me",
    "username": "site-<slug>-v1",
    "password": "<secret>",
    "key": "<secret>"
  }
}
```

Home Assistant gets `<url>/sites/` with `backup_path=/`. Provisioning reads the golden backup from `<url>/golden/` with the same login. A Box whose bundle has no `backup` is provisioned as today, with no store and no golden backup.

## Backup store layout (bucket `ha-fleet-backups`)

```text
sites/<slug>/...            # Site login site-<slug>-v<N>: read, write, this Site only
golden/<sha256>.tar         # every valid Site login: read only
golden/current.json         # {"sha256","key","owner_username","owner_password","made_at","saved_at","saved_by"}
                            # admin login: everything, at /all/
```

## Box files

| path | meaning |
|---|---|
| `/var/lib/ha-fleet/ha-provisioned` | provisioning is complete (exists today) |
| `/run/fleet-pull.lock` | held by a Run, or by a Reset for its whole length |
| `/var/lib/ha-fleet/golden.json` | the golden sha256 and owner login of a provisioning in progress; deleted with the mark's writing |
| `/var/lib/ha-fleet/golden/<sha256>.tar` | the downloaded golden backup; deleted after the restore |
| `/var/lib/ha-fleet/site-export/` | the config export's clone of the Site repo |

## Box events (new kinds)

| kind | when | fields |
|---|---|---|
| `reset_started` | `fleet-reset` holds the lock | `by`: `fleet-manager` or `home-assistant` |
| `reset_backup` | the pre-Reset backup is in the store | `name` |
| `reset_no_backup` | no pre-Reset backup | `reason` |
| `reset_wiped` | the VM disk is deleted | |
| `golden_skipped` | no golden backup used | `reason` |
| `provisioned` | `ha-bootstrap` wrote the mark | `golden_sha256` or null |
| `provision_failed` | `ha-bootstrap` failed before the mark | `reason` |
| `config_export_failed` | the nightly export failed | `reason` |

## Reset states (shown on the Site page)

```text
queued -> started -> backup made | no backup -> wiped -> provisioned
                                             \-> provision failed
```

## Site repo: `last-export` (2026-12-24)

One line, the UTC time of the export in ISO 8601, at the repo root. Written every night, so every night is one commit "Home Assistant config, <day>".
