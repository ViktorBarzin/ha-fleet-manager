# HA Fleet manager

The web page where Fleet admins enroll, watch and update the Home Assistant
Boxes at client Sites, at `ha-fleet.viktorbarzin.me`. The words follow the
fleet glossary (`ha-fleet/fleet` `GLOSSARY.md`): Site, Box, Service tag,
Enrollment, Run, Release, Connection, Move, Rotation, Request.

It is two processes from one repo, on the default app stack (ADR-0001):

| process | image | does |
|---|---|---|
| web app | `ghcr.io/viktorbarzin/ha-fleet-manager` (`Dockerfile`) | Authentik sign-in for the `HA Fleet Admins` group; shows status, logins and History; writes one `requests` row per button |
| worker | `ghcr.io/viktorbarzin/ha-fleet-manager-worker` (`Dockerfile.worker`) | claims one queued Request at a time, checks it again, runs `homelab fleet ...`; polls `homelab fleet status --json` every 10 minutes; tells Slack what changed |

The web app has no Kubernetes rights and no Vault write. It reads Vault
`secret/ha-fleet-login/<slug>` only, for Show logins, and only for a Fleet
admin who signed in within the last 10 minutes; each reveal is a `reveals`
row. The worker holds the admin keys. Plan:
`https://pages.viktorbarzin.me/shared/2026-12-09-ha-fleet-manager.html`.

## Pages

| page | what |
|---|---|
| Fleet `/` | every Site from `site_status` and `planned_sites`, with its Stage (`src/lib/stages.ts`) and counts per Stage state, Service tag, Connection, VPN online and last seen, last Run, Release, HA version; Run now, Run all |
| Site `/sites/<slug>` | Progress: the six steps with their times; status, Run now, Rotate tunnel, Move to the next Connection, Show logins, enrollment events from the boot server, its Requests, Remove (type the slug; power the Box off first). A Planned Site shows a Service tag box that enrolls it, and Delete this plan |
| Enroll `/enroll` | slug, Service tag, Profile, Location, time zone, checked with the CLI's patterns (`src/lib/fleet.ts`); an empty Service tag saves a Planned Site |
| How it works `/how` | the six steps, who does each and how long it took on the test Box, a diagram of the parts, and what a client does so the Boxes can use their domain |
| Connections `/connections` | Domain: where the Boxes are reached (`<host prefix><site>.<domain>`); Finish switching when a switch stopped half way; Change domain, which signs in with Cloudflare and then offers the domains that sign-in sees in a dropdown, with an optional host prefix (see below) |
| History `/history` | every Request, newest first, with its output |
| USB stick `/stick` | a wizard, one question or command per screen: is the stick FAT32; if not, which computer (this browser's OS offered first, from its user agent), then find the stick and format it with a command that checks the disk is on USB (`src/lib/stick-commands.ts`); then Write to stick, which in Chrome or Edge copies the image's files onto the stick and reads them back. Other browsers get the image to download for Etcher |

The header has a Light and Dark switch. The app is light unless Dark is
picked; the choice is kept per browser (`src/lib/theme.ts`), and a head
script applies it before the first paint.

A Stage comes from what the app already has: the Site's plan, its newest
Enroll Request, the boot server's entry for its Service tag
(`GET /api/admin/entries`, read token) and its events, and the last status
poll. The boot server has no push, so the Site page polls it every 30 s.

The stick image is `public/ha-fleet-usb.img`, a copy of the fleet repo's
`usb/ha-fleet-usb.img` (`ha-fleet/fleet` commit 0a9687f). When that image
changes, copy it here and update `STICK_IMAGE.sha256` in `src/lib/stick.ts`;
the unit test fails until both match. Browsers cannot write a raw image to a
USB stick, so the page writes the image's files instead (`stickFiles` reads
the FAT12 image) through the File System Access API. A UEFI firmware boots
`\EFI\BOOT\BOOTX64.EFI` from the FAT32 stick the same as from the image.

## Request kinds and the commands the worker runs

`src/worker/argv.ts`; flags take the `--name=value` form, and nothing goes
through a shell.

| kind | command |
|---|---|
| enroll | `homelab fleet add <slug> <tag> --profile=P [--location=L] --timezone=TZ --no-vaultwarden` |
| remove | `homelab fleet remove <slug> --yes` |
| run | `homelab fleet run <slug>` or `--all` |
| rotate | `homelab fleet tunnel rotate <slug>` |
| move | `homelab fleet tunnel move <slug>\|--all <domain>` |
| save-connection | `homelab fleet connection save --domain=D --host-prefix=P --account-id=A --zone-id=Z`, token on stdin. The page no longer makes one; old rows still parse |
| promote-connection | `homelab fleet connection promote` |
| save-cloudflare-app | none: infra sets the Cloudflare app now. The app makes no such Request; an old row is refused and loses its `client_secret` |
| connect | `homelab fleet connection connect --redirect-uri=U`, `{"code","code_verifier"}` as JSON on stdin; its last stdout line is `domains: <names>` |
| use-domain | `homelab fleet connection use <domain> --host-prefix=P` (P may be empty) |

After run, rotate, move, enroll, remove and use-domain the worker polls status
at once; after a Connection command, at start and on every status poll it
refreshes the cached `connection list --json` and `connection app show --json`
(the client ID in `cloudflare_app`), so a change made with the CLI shows within
one poll. When a Request ends, done or failed, the worker erases its
`api_token`, `client_secret`, `code` and `code_verifier`; the History never
shows them.

## Sign in with Cloudflare

A Fleet admin connects a client's Cloudflare account without handling an
API token or the client's password. The fleet has one OAuth app, which
infra Terraform registers in our own Cloudflare account and keeps private
(`stacks/cloudflared`). Infra writes its client ID and secret to Vault
`secret/ha-fleet/_cloudflare_app`; the worker's `connection app show
--json` caches the client ID in `cloudflare_app`. Until it has one, Change
domain comes back to Connections saying so.

1. The client creates a free Cloudflare account, buys the domain in it
   with Cloudflare Registrar (or adds a domain they own and switches its
   nameservers), and invites the Fleet admin's Cloudflare login as an
   Administrator under Manage Account > Members. `/how` lists these steps.
2. The Fleet admin accepts the invite and clicks Change domain on
   Connections, which opens `GET /connections/connect` (no query). With
   no sign-in here in the last 10 minutes it sends the admin to sign in
   again, and the return path is `/connections/connect`, so the browser
   goes straight on. It stores a pending sign-in in `cloudflare_sign_ins`
   (state and PKCE verifier, 32 random bytes each, and the admin) and
   redirects to Cloudflare's authorize page with the S256 challenge. No
   cookie holds any of it.
3. The admin signs in to Cloudflare as themselves, picks the client's
   account and approves. Cloudflare sends the browser to
   `GET /connections/callback?code=&state=`, which takes the pending
   sign-in once, for the same admin, within 10 minutes, and queues a
   `connect` Request. Expired rows are deleted on the way.
4. The worker runs `connection connect`: the CLI swaps the code, keeps
   the sign-in in Vault for 10 minutes and prints the domains it sees.
   The page reads the admin's newest connect (`src/lib/domain-choice.ts`)
   and offers those domains for 10 minutes after it finished.
5. The admin picks a domain and an optional host prefix and clicks Use
   this domain, which queues `use-domain`. The CLI makes the token for
   that domain, saves the Connection, moves every Site and promotes it.
   If it stops half way, Finish switching queues Move every Site and
   Promote.

The public origin is `CLOUD_PUBLIC_URL` on Cloud, else the first
`PUBLIC_ORIGINS` entry; never the request's Host header.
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
| `VAULT_ADDR` | none | Vault; unset turns Show logins off |
| `VAULT_ROLE` | `ha-fleet-web` | the Kubernetes-auth role |
| `VAULT_AUTH_PATH` | `kubernetes` | the auth mount |
| `VAULT_K8S_TOKEN_FILE` | the mounted service account token | the JWT for the login |
| `VAULT_LOGIN_PREFIX` | `ha-fleet-login` | under KV mount `secret` |

Worker:

| name | default | what |
|---|---|---|
| `DATABASE_URL`, `DATABASE_PASSWORD_FILE` | none | as the web app |
| `HOMELAB_BIN` | the image sets `/usr/local/bin/homelab` | the CLI |
| `HOMELAB_CWD` | the worker's own | the directory the CLI runs in: the unlocked infra checkout |
| `HOMELAB_SYNC_BRANCH` | unset: no sync | before each Request, `git fetch origin <branch>` and `git reset --hard origin/<branch>` in `HOMELAB_CWD`; a failed sync fails the Request and runs nothing |
| `VAULT_ADDR` and `VAULT_ROLE` | unset: no login | a Kubernetes-auth login per CLI run (`VAULT_AUTH_PATH`, default `kubernetes`; `VAULT_K8S_TOKEN_FILE`, default the service account token); the CLI gets the token as `VAULT_TOKEN`, and the worker revokes it when the run ends |
| `SLACK_WEBHOOK_URL` or `SLACK_WEBHOOK_URL_FILE` | unset sends nothing | Slack #alerts |

plus whatever `homelab fleet` needs: `FLEET_SSH_KEY`, `FLEET_SSH_PROXY`,
`PRESENCE_DSN` for the presence claim of `homelab tf apply`, and
`TF_PLUGIN_CACHE_DIR`. The CLI gets the worker's environment without the
`DATABASE_*`, `SLACK_WEBHOOK_URL*`, `HOMELAB_BIN`, `HOMELAB_CWD` and
`HOMELAB_SYNC_BRANCH` names. The image carries `tailscaled`
for a userspace VPN node (`--tun=userspace-networking`) and `presence` with
pymysql.

## Run locally

Bun 1.4.3 or newer; on the devvm put `/usr/local/bin` first on PATH. With a
throwaway Postgres (`docker run -e POSTGRES_PASSWORD=dev -p
127.0.0.1:5433:5432 postgres:18`):

```sh
bun install
export DATABASE_URL=postgres://postgres:dev@127.0.0.1:5433/postgres
bun run build && bun run migrate
DEV_USER=me PORT=3100 bun run dev          # http://127.0.0.1:3100 as a Fleet admin
HOMELAB_BIN=src/worker/testdata/fake-homelab bun src/entrypoints/worker.ts   # needs the FAKE_* names, see the script
```

Before a push: `bun run check && bun run build && bun run typecheck &&
TEST_DATABASE_URL=<admin url> bun run test && TEST_DATABASE_URL=<admin url>
bun run test:e2e`. CI runs only the lint, the typecheck and the two image
builds. AGENTS.md has the stack's code conventions.
