# HA Fleet manager

The web page where Fleet admins enroll, watch and update the Home Assistant
Boxes at client Sites, at `ha-fleet.viktorbarzin.me`. The words follow the
fleet glossary (`ha-fleet/fleet` `GLOSSARY.md`): Site, Box, Service tag,
Enrollment, Run, Release, Rotation, Request, plus the fleet default and a
Box's own domain (below).

It is two processes from one repo, on the default app stack (ADR-0001):

| process | image | does |
|---|---|---|
| web app | `ghcr.io/viktorbarzin/ha-fleet-manager` (`Dockerfile`) | Authentik sign-in for the `HA Fleet Admins` group; shows status, logins, Resets, the golden backup and History; writes one `requests` row per button, and Site photos to `site_photos`; serves the backup store's gauges on `/metrics` |
| worker | `ghcr.io/viktorbarzin/ha-fleet-manager-worker` (`Dockerfile.worker`) | claims one queued Request at a time, checks it again, runs `homelab fleet ...`; polls `homelab fleet status --json` (with the Boxes' history) and `homelab fleet domain list --json` every 10 minutes; reads and prunes the backup store every 10 minutes; tells Slack what changed |

The web app has no Kubernetes rights and no Vault write. It reads Vault
`secret/ha-fleet-login/<slug>` for Show logins and
`secret/ha-fleet/_recovery/<slug>` for Show Recovery key, and only for a
Fleet admin who signed in within the last 10 minutes; each reveal is a
`reveals` row with its `kind`, `login` or `recovery`. Until the web role may
read `_recovery`, Vault's 403 shows as a message on the Site page. The worker holds the admin keys. Plan:
`https://pages.viktorbarzin.me/shared/2026-12-09-ha-fleet-manager.html`.

## Pages

| page | what |
|---|---|
| Fleet `/` | every Site from `site_status` and `planned_sites`, with the thumbnail of its photo first (a blank of the same size when it has none), its Stage (`src/lib/stages.ts`) and counts per Stage state, Service tag, Domain (and "own domain" when it does not follow the default), VPN online and last seen, last apply, Release, HA version, and the warnings "Secure Boot is off" and "Disk not encrypted"; Apply config now, Apply config to all. A click anywhere in a row opens the Site |
| Site `/sites/<slug>` | A header: the Site's photo, name and address, its Stage in one line (or the Reset's, while one is queued, runs, gave no result or failed), last seen and Home Assistant version, the warnings "Secure Boot is off" and "Disk not encrypted" when the last Run says so, and two buttons, Show logins (with the Site's backup store URL, store login and backup key; it turns into Hide logins) and Apply config now. Above the tabs: a rename notice, a Locked Box's notice (the parts of the Boot chain that changed, from the newest `locked` event, and what to do) with Show Recovery key, and such a Reset with its steps. Three tabs, kept in `?tab=` (spec 004): **Overview**: the six steps while the Site is not Live, Blocked devices while the guard blocks one (IP, MAC, why in plain words, until when, and Never block), "Nothing needs attention." on a fine Site, and the 5 newest events; **Activity**: the Box's events, newest first, 15 and then the rest, each with its time, a mark when the Box logged it before its clock was set, and a line where the Box's journal lost events; the Site's Requests; the boot server's events in a closed Install log; **Settings**: Photo (Add, Replace or Delete; a file, or the camera on a phone), Address (whether the Box follows the fleet default, and Change address, a picker that moves this Box only), the Box's Service tag, last apply and Release, the Never blocked list with Remove, and a closed "Rarely needed" section: Show Recovery key (the key of the Site's current Service tag), Rotate tunnel, Reset (below), Rename (below) and Remove (type the slug; disabled while the Box is online). A Planned Site shows its domain, a Profile dropdown (its plan's profile preselected) and a Service tag box that enroll it, Delete this plan, and the Photo card |
| Add Site `/enroll` | slug, Service tag, Profile, Location, time zone, checked with the CLI's patterns (`src/lib/fleet.ts`); Profile is a dropdown of the fleet repo's profiles (below), preselected on `wyse-5070` when listed; and the Domain picker, which starts on "Fleet default"; an empty Service tag saves a Planned Site, which keeps the domain for its Enroll |
| How it works `/how` | the six steps, who does each and how long it took on the test Box, a diagram of the parts, and what a client does so the Boxes can use their domain |
| Domains `/connections` | the fleet default domain: where Boxes that follow the default are reached (`<host prefix><site>.<domain>`); a dropdown of the domains the fleet's Cloudflare key sees (not yet active ones listed but disabled), an optional host prefix, a preview, and Set fleet default (below) |
| History `/history` | every Request, newest first, with its output |
| Template `/base` | the current golden backup (the UI says template) as the worker last read it from the store: SHA-256, size, when it was made, when it was saved and by whom; "not read yet" before the worker's first read; and the `homelab fleet golden save <file>` command that replaces it |
| USB stick `/stick` | a wizard, one question or command per screen: is the stick FAT32; if not, which computer (this browser's OS offered first, from its user agent), then find the stick and format it with a command that checks the disk is on USB (`src/lib/stick-commands.ts`); then Write to stick, which in Chrome or Edge copies the image's files onto the stick and reads them back. Other browsers get the image to download for Etcher. Under the wizard, what the Installer does at the Box: BIOS AC Recovery to Power On, POST Behavior to Continue on Warnings, and a line of at least 50 Mbit/s for the install |

The pages sit in the shared App shell from `@viktorbarzin/ui`: a sidebar
on desktop, and on a phone a tab bar with Fleet, Add Site, Domains, History
and Template plus a Menu that opens every page, the colour mode and the
account. The app follows the device's light or dark mode until a person
picks Light, Dark or Device in the colour mode menu; the choice is kept per
browser, and the library's head script applies it before the first paint.
Components and the theme come from the library (`ui-guard` in `bun run
check` rejects local copies and fixed colours); the fleet's status and role
colours are variables in `src/theme.css`.

A Stage comes from what the app already has: the Site's plan, its newest
Enroll Request, the boot server's entry for its Service tag
(`GET /api/admin/entries`, read token) and its events, and the last status
poll. The boot server has no push, so the Site page polls it every 30 s.
A Box is Locked while its entry has `locked_at` and no status poll since then
has seen it online; Locked comes before a failed configuration, a failed
apply and Offline.

The stick image is `public/ha-fleet-usb.img`, a copy of the fleet repo's
`usb/ha-fleet-usb.img` (`ha-fleet/fleet` commit 0a9687f). When that image
changes, copy it here and update `STICK_IMAGE.sha256` in `src/lib/stick.ts`;
the unit test fails until both match. Browsers cannot write a raw image to a
USB stick, so the page writes the image's files instead (`stickFiles` reads
the FAT12 image) through the File System Access API. A UEFI firmware boots
`\EFI\BOOT\BOOTX64.EFI` from the FAT32 stick the same as from the image.

## A Box's history and its guard

Each Box logs events to its journal: a power cut, a crash, a moved cable, a
lost or slow line, an HA restart, a device its guard blocked. The status
poll passes `--history-cursor <slug>=<cursor>` for each Site whose cursor
the worker holds, and each row of `status --json` brings the events since
then, a new `history_cursor`, `history_gap` when the Box's journal no
longer had the cursor, and `blocked`, the devices the guard blocks now.
The worker stores the events in `box_events` (once per Site, time, kind and
message), a `history_gap` row before the events that follow a gap, and the
cursor in `site_status.history_cursor`. It keeps 90 days. The Box page's
History shows each event's message, and beside it the event's `name` and
`reason` fields when it has them (`eventDetail` in `src/lib/fleet.ts`), so
a failed config export or an unused golden backup says why. A Box that does
not answer keeps its blocked list from the last time it did. A CLI from
before history prints none of these fields and prints no cursor, so the
worker never passes it the flag; the Box page then says it has no history
yet.

An exempt address is an IPv4 address or an IPv6 /64 (`src/lib/guard.ts`);
the guard never blocks it. The Never block button queues `exempt` for the
device's address (an IPv6 device's /64), and Remove queues its removal.
`status --json` does not list a Site's exempt addresses, so the Site page's
Never blocked list (Settings) shows those of this app's own `exempt` Requests: one made with `homelab
fleet exempt` at the devvm does not show there.

## Reset, backups and the golden backup

Reset on a Site page opens a dialog that needs the slug typed, then queues
`reset`. While a `reset` Request of the Site is queued or running, another
is refused, and the button is off. The worker leaves a queued `reset` of a
Box that the last status poll saw offline in the queue
(`src/worker/queue.ts`), and runs it once a poll sees the Box online,
however long that takes. While it waits, the Site page says "Waiting for
the Box to come online", and "Cancel the Reset" fails it. The
Box backs Home Assistant up to the store, wipes it and provisions it again;
each step is a Box event (`reset_started` with `by`, `reset_backup`,
`reset_no_backup`, `reset_wiped`, `golden_skipped`, `provisioned`,
`provision_failed`). The Site page shows the newest Reset's steps from the
newest `reset` Request and those events (`src/lib/reset.ts`); a Reset
started from Home Assistant has events only. Events arrive with the status
poll, so a step shows up to 10 minutes late; the page re-reads every 30 s
while a Reset runs. A Reset with no `provisioned` or `provision_failed`
whose Box has been online for 90 minutes since its last step shows "No
result reported", and the button is on again. The Box counts as online
since the poll that last moved the Site's `changed_at`. Times are
compared on the fleet
manager's clock (the Request's times and each event's `received_at`), so
a Box clock that is off changes nothing. A failed Request shows the CLI's
last line, and "reset already running" shows as "A Reset is already
running."

Every 10 minutes, with the status poll, the worker reads the fleet backup
store over WebDAV at `<HA_FLEET_BACKUPS_URL>/all/` with the `admin` login
(`src/worker/store.ts`). Home Assistant writes each backup in a Site's
folder `sites/<store id>/` as `<base>.tar` and `<base>.metadata.json`; the
store id is the slug the Site was added with, which a rename keeps. A
weekly backup (Sundays at 02:00 Site time) has
`extra_metadata.with_automatic_settings` true; the worker keeps the 4
newest per Site, whichever Home Assistant instance made them, and deletes
the rest. A backup named `Pre-Reset ...` is deleted after
30 days. A backup made by hand, or a `.tar` whose metadata does not
parse, is never deleted. A `.tar` with no metadata file at all is an upload
under way or one that was cut off (Home Assistant leaves those behind and
its Backups page does not list them); once the store's last-modified time
is over a day old, the worker deletes it. Backup files never change, so the worker reads each
metadata file once and keeps it in memory; a later poll reads only new
ones. The store's ingress allows a client 10 requests a second, so a 429
is asked again after a second, up to 5 times. Any other failed request
fails the read. It then writes `backup_status`: one row per Site folder
(newest backup, bytes), `_store` (all bytes and the quota) and `_golden`
(the current golden backup from `golden/current.json`, without its key or
owner login; `golden` null when none is saved). A failed read writes
nothing and deletes nothing. The web app's `/metrics` serves from it
`ha_fleet_backup_store_bytes`, `ha_fleet_backup_store_quota_bytes`,
`ha_fleet_backup_status_read_seconds` and
`ha_fleet_site_backup_newest_seconds{site}`, the last for each Site in the
fleet: its newest backup; with none, its newest `provisioned` event; with
neither, the first status poll whose Run named a Home Assistant version
(`site_status.ha_seen_at`), so a Box provisioned before the store, or over
90 days ago, still has a series. A series with no value is absent.

At start and every 10 minutes, but not after a Request, the worker runs
`homelab fleet mirror --all --check --json` with no shell
(`src/worker/repos.ts`). The CLI only reads: for each fleet repo
(`ha-fleet/fleet`, `viktor/fleet-boot` and every Site repo) its private
GitHub copy, Forgejo's last push to it and that push's error, and for a
Site repo the newest commit that touched `last-export`, the nightly config
export's stamp. The worker writes `repo_status`, one row per repo:
`mirror_ok_at` is the newest push with no error. Forgejo moves its push time
on a failed push too, so after a failed push the row keeps the time from
the read before; a repo with no GitHub copy has none. A repo the CLI could
not read at all keeps its copy, last good push and export from the read
before. A read with an element in the wrong shape stores the rest and
deletes nothing; a complete read deletes the rows of repos the CLI no
longer lists. A failed read writes nothing. A rename moves the Site's row
to `ha-fleet/site-<new slug>` with its last good push. `/metrics` serves
from it `ha_fleet_repo_mirror_ok_seconds{repo}`, the last good push for each
row, 0 when the repo has no GitHub copy or no good push yet, and
`ha_fleet_site_config_export_seconds{site}`, each Site's newest export,
with the same stand-ins as `ha_fleet_site_backup_newest_seconds` when it
has none. The alerts on them, `HAFleetRepoMirrorBroken` and
`HAFleetConfigExportStale`, are in infra `stacks/monitoring`.

## Site photos

Each Site slug has at most one photo, to tell the Sites apart. The page
shrinks the picture before it sends it (`src/lib/photo-resize.ts`): a JPEG at
most 1600 pixels on its long side and a 160 pixel thumbnail. It turns a phone
photo upright and drops its EXIF tags, so the location never leaves the
browser. The web app keeps both in `site_photos` in its own database, never
in a repo, and serves them at `/api/sites/<slug>/photo` (`?size=thumb` for
the thumbnail) to Fleet admins only. The server takes only a JPEG, PNG or WebP by its own bytes, at most
2 MB for the photo and 100 KB for the thumbnail; a refused picture leaves the
old photo, and the page shows why (`src/lib/photo.ts`). A photo belongs to
the slug: a Planned Site and its enrolled Box share it, and removing the Site
keeps it, so a slug used again shows it until someone replaces or deletes it.
Each write tells every open Fleet list and Site page to refetch. The
Installer page's API returns no photo.

## The Installer page's API

`GET /api/installer/sites` serves the Installer page, which lives on the
Installer's own web site, outside this repo. It takes one bearer token
(`INSTALLER_PAGE_TOKEN`, Vault `secret/ha-fleet-manager`
`installer_page_token`) and no sign-in, since the caller is that web site's
server. It answers `{polled_at, sites}`, each Site with only its Location (the
boot server's, a plan's, or else its slug), one of `works`, `installing`,
`offline`, `needs_look`, `since`, its HA `url` and `step` of `steps`: no
Service tag, login or log. The four words come from the Fleet's Stage
(`src/lib/installer.ts`): Live is `works`, Offline is `offline`, every other
problem is `needs_look` and the rest is `installing`.

## Profiles

A profile is a `.yml` file under `profiles/` in the public fleet repo
(`ha-fleet/fleet`, branch `main`); `homelab fleet add --profile=P` fetches
it. The web app lists them from Forgejo's contents API (no token) and keeps
the list in memory for 5 minutes (`src/server/profiles.server.ts`). Enroll
and a Planned Site's page offer only those, and the server refuses a
profile not in the list, so a typo never reaches the CLI. While Forgejo
cannot be reached, the page shows that the list could not be loaded and
nothing can be enrolled or planned.

## Request kinds and the commands the worker runs

`src/worker/argv.ts`; flags take the `--name=value` form, and nothing goes
through a shell.

| kind | command |
|---|---|
| enroll | `homelab fleet add <slug> <tag> --profile=P [--location=L] --timezone=TZ --no-vaultwarden` |
| remove | `homelab fleet remove <slug> --yes` |
| run | `homelab fleet run <slug>` or `--all` |
| rotate | `homelab fleet tunnel rotate <slug>` |
| default-domain | `homelab fleet domain default <domain> --host-prefix=P` (P may be empty) |
| site-domain | `homelab fleet domain set <slug> <domain> --host-prefix=P`, or `homelab fleet domain set <slug> --default` |
| exempt | `homelab fleet exempt <slug> <address>`, or with `--remove`; args `{address, action}`, action `add` or `remove` |
| rename | `homelab fleet rename <slug> <to>`; args `{to}`, and `from` once the worker moved the Site's rows |
| reset | `homelab fleet reset <slug>`; args `{}`. It waits in the queue while the Box is offline |

The enroll command gets `--domain=D --host-prefix=P` only when the Box has
its own domain. A row of a kind this release no longer runs (`move`,
`use-domain`, the old connection kinds) is refused with `unknown kind`, and
the History shows it under its stored kind. No Request carries a secret.

After run, rotate, enroll, remove, default-domain, site-domain, rename and reset the
worker polls status at once. Slack hears of a status poll's changes: a new last
Run result, Release or HA version at once; a Box offline only after the
polls have seen it offline for 1 hour (one message, "offline for 1 h 2
min"), and then "back online after 3 h 10 min" when it returns. A shorter
drop tells Slack nothing, and a Box never on the VPN yet has no clock. Each
new `needs_person` Box event is one message, "needs a person: <the event's
message>"; an event read again stays quiet. After default-domain and site-domain, at start and on
every status poll it refreshes the cached `domain list --json` (one row in
`domain_list`), so a change made with the CLI or in Cloudflare shows within
one poll. A failed or garbled read keeps the list stored before; before the
first read there is no row, and the pages say the list is not loaded yet.

## Renaming a Site

The Site page's Rename card (Settings, Rarely needed) takes the new slug and the current slug typed
again, and queues a `rename` Request through the same fleet-wide lock as a
domain change: one domain change or rename at a time. The page and the
worker each refuse a new slug that breaks the slug rules, equals the
current slug, or is a Site in `site_status` or a planned Site. Planning
or enrolling a free slug is refused while it is the new slug of a queued
or running rename, or of one that stopped while its Site is still under
the old slug. The CLI does the rename (infra `docs/architecture/ha-fleet.md`, "Renaming a
Site").

While a rename is queued or running, the web app refuses enroll, remove,
rotate, exempt, site-domain and default-domain with a message that names
the rename; apply config still runs. A rename that stopped blocks nothing
here: the CLI and the stack refuse other applies while its `renaming_to`
mark is set, and that refusal reaches the admin as the Request's output.

A rename that failed after changing something shows "Finish rename to
<new>" on its old slug's page, and on the new slug's page once its rows
moved there; it queues the same pair, which the
checks accept whichever slug the fleet holds by then. A failure counts as
changing nothing when the worker refused it or never ran it (`refused:`
or `not run:`), the CLI stopped at step 1, the Box check, or the CLI
refused it before step 1 (exit code 1 with no `failed at step` line, such
as `cannot rename ...; nothing changed`). A Finish that changed nothing
keeps "Finish rename", with its own reason. A Finish the CLI
refuses because the new slug no longer records the old one (the rename
was finished elsewhere) shows the rename as done. A first rename that
changed nothing shows its reason on its old slug's page, above a Rename
card that stays.

`homelab fleet status --json` gives a Site's `renaming_to` (old slug,
steps 2 to 6) and `renamed_from` (new slug, steps 6 to 11). Each status
poll, before it stores the poll, moves the rows of a renamed Site whose
old slug the poll lacks and whose new slug it has: `site_status`,
`box_events`, `requests`, `reveals`, `planned_sites` and `site_photos`. A
done rename moves them. A failed one that changed something moves them
only when the poll confirms the pair: the new slug's `renamed_from` is the
old slug, or the new slug is new here and has the Service tag the old one
had. So another Box that later takes the new slug keeps its own rows. A
rename that no Request here records, such as one run at the devvm with
`homelab fleet rename`, moves only when a poll sees the new slug's
`renamed_from` name the old slug, since the Service tag alone also matches
a Box retired and enrolled again under another slug. The worker then adds
a rename Request for it, requested by `homelab fleet`: failed while the
new slug still has `renamed_from`, so the page offers "Finish rename",
and done once it no longer has. A devvm rename that finishes between two
polls is not seen as a rename: its old slug's rows stay as a removed
Site's do. Queue renames from the fleet manager to keep the history. The same done Request ends a stopped
rename that was finished at the devvm. A moved rename
Request gets `args.from` and is not moved again; a Finish of a pair whose
rows already moved moves only its own Request. So a later Site under
either slug keeps its own rows; a queued or running rename keeps its slug.
Where a key collides, the old slug's row wins: its status row keeps the
history cursor, and its plan and photo replace any under the new slug,
such as the photo a removed Site of that slug left. A poll never prunes
the slugs these renames name. When a rename
the page followed is done and its rows moved, the page opens the new
slug's page by itself; the old slug's page says "This Site was renamed to
<new>" until a new Site or plan takes the old slug.

## Picking the domain

A Box is reached at `<host prefix><site>.<domain>`. The fleet has one
default domain and host prefix (the prefix may be empty); each Box either
follows it or has a domain and prefix of its own.

The fleet holds one Cloudflare key over every account of Viktor's
Cloudflare login, so no Fleet admin signs in to Cloudflare. A client gets
their domain onto the list like this (`/how` lists the same steps):

1. The client creates a free Cloudflare account, buys the domain there (or
   adds a domain they own and switches its nameservers to Cloudflare), and
   invites Viktor's Cloudflare login as an Administrator under Manage
   Account > Members.
2. Viktor accepts the invite. The worker's next `domain list --json` lists
   the domain with Cloudflare's zone status; it can be picked once the
   status is `active`.
3. A Fleet admin either sets it as the fleet default on Domains (Set
   fleet default queues `default-domain`: every Box that follows the
   default moves, and Boxes with their own domain stay), or gives it to one
   Box on that Box's page (Move this Box queues `site-domain`; the first
   option, "Fleet default", sends the Box back to the default). Add Site
   offers the same picker, preselected on "Fleet default".

The server refuses a domain not in the cached list or not active, and a
host prefix outside `^([a-z0-9][a-z0-9-]{0,29})?$`. One domain change runs
at a time for the whole fleet: while a `default-domain` or `site-domain` is
queued or running, another is refused ("A domain change is already
queued"). The app has no lock per Box, so this one advisory lock covers
both. The CLI moves a Box with a new tunnel and removes the old one only
after the new name answers.

A Request left `running` by a stopped worker fails with `worker restarted`
when the next one starts. SIGTERM stops the claiming and waits for the
Request in hand, so give the pod a termination grace period longer than an
apply of the ha-fleet stack.

## Environment

Web app: the `tanstack_app` module's env contract (infra
`modules/kubernetes/tanstack_app`), plus

| name | default | what |
|---|---|---|
| `FLEET_BOOT_URL` | none | the boot server, e.g. `https://fleet-boot.viktorbarzin.me` |
| `FLEET_READ_TOKEN` or `FLEET_READ_TOKEN_FILE` | none | the boot server's read token (GET routes only) |
| `FLEET_PROFILES_URL` | the fleet repo's `profiles/` on `main`, Forgejo contents API | where the Profile dropdown is listed from |
| `FLEET_PROFILES_CACHE_SECONDS` | `300` | how long a profile list is kept; `0` asks every time |
| `VAULT_ADDR` | none | Vault; unset turns Show logins off |
| `VAULT_ROLE` | `ha-fleet-web` | the Kubernetes-auth role |
| `VAULT_AUTH_PATH` | `kubernetes` | the auth mount |
| `VAULT_K8S_TOKEN_FILE` | the mounted service account token | the JWT for the login |
| `VAULT_LOGIN_PREFIX` | `ha-fleet-login` | under KV mount `secret` |
| `VAULT_RECOVERY_PREFIX` | `ha-fleet/_recovery` | the Recovery keys, under KV mount `secret` |
| `HA_FLEET_BACKUPS_URL` | `https://ha-fleet-backups.viktorbarzin.me` | the backup store; Show logins gives Home Assistant `<url>/sites/` |
| `INSTALLER_PAGE_TOKEN` or `INSTALLER_PAGE_TOKEN_FILE` | none | the bearer token of `/api/installer/sites`; unset answers 404 there |

Worker:

| name | default | what |
|---|---|---|
| `DATABASE_URL`, `DATABASE_PASSWORD_FILE` | none | as the web app |
| `HOMELAB_BIN` | the image sets `/usr/local/bin/homelab` | the CLI |
| `HOMELAB_CWD` | the worker's own | the directory the CLI runs in: the unlocked infra checkout |
| `HOMELAB_SYNC_BRANCH` | unset: no sync | before each Request, `git fetch origin <branch>` and `git reset --hard origin/<branch>` in `HOMELAB_CWD`; a failed sync fails the Request and runs nothing |
| `VAULT_ADDR` and `VAULT_ROLE` | unset: no login | a Kubernetes-auth login per CLI run (`VAULT_AUTH_PATH`, default `kubernetes`; `VAULT_K8S_TOKEN_FILE`, default the service account token); the CLI gets the token as `VAULT_TOKEN`, and the worker revokes it when the run ends |
| `SLACK_WEBHOOK_URL` or `SLACK_WEBHOOK_URL_FILE` | unset sends nothing | Slack #alerts |
| `HA_FLEET_BACKUPS_ADMIN_PASSWORD` or `HA_FLEET_BACKUPS_ADMIN_PASSWORD_FILE` | unset: no store read | the store's `admin` password, Vault `secret/ha-fleet-backups` `admin_password` |
| `HA_FLEET_BACKUPS_URL` | `https://ha-fleet-backups.viktorbarzin.me` | the backup store, with no path |
| `HA_FLEET_BACKUPS_QUOTA_BYTES` | `10737418240` | the store's quota, for `ha_fleet_backup_store_quota_bytes` |

plus whatever `homelab fleet` needs: `FLEET_SSH_KEY`, `FLEET_SSH_PROXY`,
`PRESENCE_DSN` for the presence claim of `homelab tf apply`, and
`TF_PLUGIN_CACHE_DIR`. The CLI gets the worker's environment without the
`DATABASE_*`, `SLACK_WEBHOOK_URL*`, `HOMELAB_BIN`, `HOMELAB_CWD`,
`HOMELAB_SYNC_BRANCH` and `HA_FLEET_BACKUPS_ADMIN_PASSWORD*` names. The image carries `tailscaled`
for a userspace VPN node (`--tun=userspace-networking`) and `presence` with
pymysql.

## Run locally

Bun 1.4.3 or newer; on the devvm put `/usr/local/bin` first on PATH. For a
throwaway Postgres use `devpg`, which keeps the data in RAM; a plain
`docker run postgres` writes to the disk etcd shares and is blocked there:

```sh
bun install
export DATABASE_URL=$(devpg start ha-fleet-manager --image postgres:18)
bun run build && bun run migrate
DEV_USER=me PORT=3100 bun run dev          # http://127.0.0.1:3100 as a Fleet admin
HOMELAB_BIN=src/worker/testdata/fake-homelab bun src/entrypoints/worker.ts   # needs the FAKE_* names, see the script
```

Before a push: `bun run check && bun run build && bun run typecheck &&
TEST_DATABASE_URL=<admin url> bun run test && TEST_DATABASE_URL=<admin url>
bun run test:e2e`. CI runs only the lint, the typecheck and the two image
builds. AGENTS.md has the stack's code conventions.
