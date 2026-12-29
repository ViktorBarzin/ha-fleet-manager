# HA Fleet manager

The fleet manager is the web app where Fleet admins enroll, watch and update
Home Assistant Boxes (Dell Wyse 5070) at client Sites. Each button queues one
Request; a worker runs it with the `homelab fleet` CLI, which owns every
change to a Box, its tunnel and its secrets. Every 10 minutes the worker also
polls the Boxes and the backup store, so the pages show each Site's Stage,
health, history and backups. It runs at `ha-fleet.viktorbarzin.me`, behind
Authentik sign-in for the `HA Fleet Admins` group.

## How it works

```mermaid
flowchart LR
    admin["Fleet admin"] -->|Authentik sign-in| web["Web app"]
    web -->|"one Request row per button"| db[("Postgres")]
    worker["Worker"] -->|"claims one Request at a time"| db
    worker -->|"writes status, events, backups"| db
    worker -->|"runs"| cli["homelab fleet CLI"]
    cli -->|"applies stacks/ha-fleet"| infra["Cloudflare Tunnel, site repo,
    logins in Vault"]
    cli -->|"SSH over the tailnet"| box["Box: Home Assistant"]
    web -->|"reads logins"| vault[("Vault")]
    web -->|"reads install events"| boot["Boot server"]
    worker -->|"reads and prunes every 10 min"| store[("Backup store")]
    box -->|"weekly backup"| store
    box -->|"pulls the signed playbook every 30 min"| fleet["ha-fleet/fleet repo"]
    client["Client"] -->|"own hostname, Cloudflare Tunnel"| box
    worker -->|"what changed"| slack["Slack"]
```

*The web app only writes rows; the worker and the CLI make every change to a Box.*

The repo builds two processes from one codebase:

| process | image | does |
|---|---|---|
| web app | `ghcr.io/viktorbarzin/ha-fleet-manager` (`Dockerfile`) | shows each Site's Stage, status, history and backups; writes one `requests` row per button, plus Planned Sites and Site photos; reveals a Site's logins from Vault to a Fleet admin who signed in within the last 10 minutes; serves the backup gauges on `/metrics` |
| worker | `ghcr.io/viktorbarzin/ha-fleet-manager-worker` (`Dockerfile.worker`) | claims one queued Request at a time, checks it again and runs one `homelab fleet` command with no shell; every 10 minutes polls `homelab fleet status --json`, the domain list, the backup store and the repo mirrors; tells Slack what changed |

The web app has no Kubernetes rights and no Vault write: it reads only
`secret/ha-fleet-login/<slug>` and `secret/ha-fleet/_recovery/<slug>`. The
worker holds the admin keys, joins the tailnet as its own node, and runs the
same CLI an admin runs at the devvm. Two workers never run one Request: the
claim is `FOR UPDATE SKIP LOCKED`.

```mermaid
sequenceDiagram
    participant A as Fleet admin
    participant W as Web app
    participant K as Worker
    participant C as homelab fleet
    participant B as Boot server
    participant X as Box
    A->>W: Add Site: slug, Service tag, Profile
    W->>W: check with the CLI's patterns, queue an enroll Request
    K->>K: claim the Request from Postgres
    K->>C: fleet add slug tag --profile=P
    C->>C: write the site list, apply stacks/ha-fleet
    C->>B: build the bundle, allow-list the tag for 30 days
    Note over X: the Installer boots the USB stick once (F12)
    X->>B: signed iPXE sends the serial
    B-->>X: Ubuntu netboot and autoinstall
    X->>B: claim the bundle once, report install stages
    X->>X: fleet-pull applies the signed playbook
    X->>B: ready or failed, with the cause
    W->>B: Site page reads the events every 30 s
    K->>C: fleet status --json every 10 min
    Note over W: the Site's Stage moves to Live
```

*Enrolling a Box: one form in the web app, then one USB boot at the Site.*

After the install the Box updates itself: it pulls the signed playbook from
`ha-fleet/fleet` every 30 minutes and skips an unsigned commit. Apply config
now queues a `run` Request for one Box or all of them. Each Sunday the Box's
Home Assistant writes an encrypted backup to the backup store; the worker
keeps the 4 newest weekly backups per Site.

The parts outside this repo (boot server, playbook, the CLI, the infra
stacks, Vault paths, the simulated test Box) are in infra
[`docs/architecture/ha-fleet.md`](https://forgejo.viktorbarzin.me/viktor/infra/src/branch/master/docs/architecture/ha-fleet.md).

## Getting started

### Prerequisites

- **Bun** 1.4.3 or newer. The server refuses to start on an older one. On
  the devvm, put `/usr/local/bin` first on `PATH`: `~/.bun/bin/bun` there is
  older.
- **Postgres**. On the devvm use `devpg`, which keeps the data in RAM; a
  plain `docker run postgres` writes to the disk etcd shares and is blocked
  there. Elsewhere any Postgres 18 you can create a database on works.
- Chromium for the end-to-end tests, installed once with
  `bunx playwright install chromium-headless-shell`.

### Run locally

```sh
bun install
export DATABASE_URL=$(devpg start ha-fleet-manager --image postgres:18)
bun run build && bun run migrate
NODE_ENV=development DEV_USER=me PORT=3100 bun run dev   # http://127.0.0.1:3100 as a Fleet admin
```

`DEV_USER` stands in for sign-in only when `NODE_ENV` is `development` or
`test` and no OIDC client is set. With no boot server, Vault or worker, the
pages load and say what is not set up yet, such as "The domain list is not
loaded yet".

To run the worker against a fake CLI, point it at the test stand-in. The
script's header lists the `FAKE_*` files it reads:

```sh
HOMELAB_BIN=src/worker/testdata/fake-homelab bun src/entrypoints/worker.ts
```

### Before a push

CI runs only the lint, the typecheck and the two image builds, so run the
tests yourself:

```sh
bun run check && bun run build && bun run typecheck
TEST_DATABASE_URL=$DATABASE_URL bun run test
TEST_DATABASE_URL=$DATABASE_URL bun run test:e2e
```

Build before the typecheck: `vite build` writes `src/routeTree.gen.ts`.
[AGENTS.md](AGENTS.md) has the stack's code conventions.

### Operating the fleet

A push to `master` builds both images on GitHub Actions and deploys the web
app with Woodpecker. The worker rolls only when its tag in infra
`stacks/ha-fleet-manager/worker.tf` moves to the new build. Enrolling,
updating and recovering Boxes, and the Vault paths each part reads, are in
the infra doc linked above.

## Pages

| page | what |
|---|---|
| Fleet `/` | every Site with its photo, Stage, Service tag, domain, VPN state, last apply, Release, HA version and warnings; Apply config to all |
| Site `/sites/<slug>` | one Site: Overview, Activity and Settings tabs; Show logins, Apply config now, Reset, Rename, Remove |
| Add Site `/enroll` | enroll a Box, or save a Planned Site with no Service tag yet |
| How it works `/how` | the six steps from plan to Live, and what a client does to use their own domain |
| Domains `/connections` | the fleet default domain and host prefix |
| History `/history` | every Request, newest first, with its output |
| Template `/base` | the golden backup every provisioning starts from |
| USB stick `/stick` | a wizard that formats a stick and writes the installer onto it from Chrome or Edge |

## Reference

[docs/reference.md](docs/reference.md) covers each page in full, a Box's
history and its guard, Reset and backups, Site photos, the Installer page's
API, profiles, the Request kinds and the commands the worker runs, renaming
a Site, picking a domain, and the environment of both processes. Feature
specs are in [specs/](specs/).
