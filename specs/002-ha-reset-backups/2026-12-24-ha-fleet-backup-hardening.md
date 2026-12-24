---
status: draft
plan: true
---

# HA fleet: config copies outside the homelab, and backup alerts that reach a person

A Site's backup uploads were refused for three nights, and no alert reached a person. After this plan, every fleet config also lives on GitHub, and each backup, export or copy problem reaches Viktor on Slack.

<p class="swatches"><span style="--c:#a5d8ff">Site</span> <span style="--c:#d0bfff">admins</span> <span style="--c:#b2f2bb">the homelab</span> <span style="--c:#d3f9d8">new part</span> <span style="--c:#ffd8a8">outside service</span></p>

## Where each copy goes

Full backups stay in the homelab; every git repo gets a private GitHub copy.

```excalidraw
[
  {"type": "rectangle", "id": "zsite", "x": 0, "y": 0, "width": 260, "height": 330, "strokeStyle": "dashed", "strokeColor": "#868e96", "strokeWidth": 1, "backgroundColor": "transparent"},
  {"type": "text", "x": 14, "y": 10, "text": "Site (Box)", "fontSize": 20, "strokeColor": "#495057"},
  {"type": "rectangle", "id": "ha", "x": 30, "y": 60, "width": 200, "height": 80, "backgroundColor": "#a5d8ff", "label": {"text": "Home Assistant\nweekly full backup", "fontSize": 16}},
  {"type": "rectangle", "id": "exp", "x": 30, "y": 220, "width": 200, "height": 80, "backgroundColor": "#a5d8ff", "label": {"text": "config export\nevery night + stamp", "fontSize": 16}},
  {"type": "rectangle", "id": "zlab", "x": 340, "y": 0, "width": 380, "height": 520, "strokeStyle": "dashed", "strokeColor": "#868e96", "strokeWidth": 1, "backgroundColor": "transparent"},
  {"type": "text", "x": 354, "y": 10, "text": "Homelab", "fontSize": 20, "strokeColor": "#495057"},
  {"type": "rectangle", "id": "store", "x": 380, "y": 60, "width": 300, "height": 80, "backgroundColor": "#b2f2bb", "label": {"text": "backup store\nGarage > NFS > Synology", "fontSize": 16}},
  {"type": "rectangle", "id": "fj", "x": 380, "y": 220, "width": 300, "height": 110, "backgroundColor": "#b2f2bb", "label": {"text": "Forgejo\nsite-<slug>, fleet, fleet-boot\npush mirror on each", "fontSize": 16}},
  {"type": "rectangle", "id": "cli", "x": 380, "y": 410, "width": 300, "height": 80, "backgroundColor": "#d3f9d8", "label": {"text": "homelab fleet mirror\n(add, rename, remove)", "fontSize": 16}},
  {"type": "rectangle", "id": "gh", "x": 820, "y": 220, "width": 220, "height": 110, "backgroundColor": "#ffd8a8", "label": {"text": "GitHub\nprivate copies\nViktorBarzin/<name>", "fontSize": 16}},
  {"type": "arrow", "start": {"id": "ha"}, "end": {"id": "store"}, "strokeColor": "#1971c2", "label": {"text": "WebDAV", "fontSize": 14}},
  {"type": "arrow", "start": {"id": "exp"}, "end": {"id": "fj"}, "strokeColor": "#1971c2", "label": {"text": "git", "fontSize": 14}},
  {"type": "arrow", "start": {"id": "fj"}, "end": {"id": "gh"}, "strokeColor": "#2f9e44", "label": {"text": "every commit", "fontSize": 14}},
  {"type": "arrow", "start": {"id": "cli"}, "end": {"id": "fj"}, "strokeColor": "#6741d9", "label": {"text": "makes mirror", "fontSize": 14}},
  {"type": "text", "x": 820, "y": 350, "text": "removed Site: archived, kept", "fontSize": 14, "strokeColor": "#495057"},
  {"type": "text", "x": 820, "y": 80, "text": "full backup ~97 MB:\ntoo big for git", "fontSize": 14, "strokeColor": "#495057"}
]
```

## How a problem reaches Viktor

Three new rules join the group "HA fleet manager"; Viktor gets the whole group on Slack.

```excalidraw
[
  {"type": "rectangle", "id": "tr", "x": 0, "y": 0, "width": 240, "height": 80, "backgroundColor": "#b2f2bb", "label": {"text": "Traefik\nPUT counts per route", "fontSize": 16}},
  {"type": "rectangle", "id": "wk", "x": 0, "y": 160, "width": 240, "height": 100, "backgroundColor": "#d3f9d8", "label": {"text": "worker, every 10 min\nmirror --all --check\n> repo_status", "fontSize": 16}},
  {"type": "rectangle", "id": "web", "x": 330, "y": 170, "width": 200, "height": 80, "backgroundColor": "#b2f2bb", "label": {"text": "web /metrics", "fontSize": 16}},
  {"type": "rectangle", "id": "prom", "x": 620, "y": 70, "width": 220, "height": 120, "backgroundColor": "#b2f2bb", "label": {"text": "Prometheus\ngroup HA fleet manager", "fontSize": 16}},
  {"type": "rectangle", "id": "nt", "x": 920, "y": 70, "width": 160, "height": 120, "backgroundColor": "#d0bfff", "label": {"text": "notify >\nViktor, Slack", "fontSize": 16}},
  {"type": "arrow", "start": {"id": "tr"}, "end": {"id": "prom"}, "strokeColor": "#495057"},
  {"type": "arrow", "start": {"id": "wk"}, "end": {"id": "web"}, "strokeColor": "#495057"},
  {"type": "arrow", "start": {"id": "web"}, "end": {"id": "prom"}, "strokeColor": "#495057"},
  {"type": "arrow", "start": {"id": "prom"}, "end": {"id": "nt"}, "strokeColor": "#6741d9"}
]
```

| Alert | Fires when | Names |
|---|---|---|
| `HAFleetBackupUploadRefused` | the store answers a PUT with other than 2xx, in the last hour | the fleet |
| `HAFleetConfigExportStale` | a Site's newest export stamp is over 48 h old | the Site |
| `HAFleetRepoMirrorBroken` | a repo has no GitHub copy, or no good push, for 24 h | the repo |
| existing four | store near full, backup over 8 days old, store not read, worker down | as today |

## Steps

Each step ends in a state we can check.

| # | Step | Check |
|---|---|---|
| 1 | Viktor makes the fleet's GitHub token; it goes to Vault `secret/ha-fleet/_github` | Vault read |
| 2 | ha-fleet-bot gets admin on `viktor/fleet-boot` only | Forgejo API |
| 3 | `homelab fleet mirror`, tested on fakes, then `--all` twice | 4 private copies; second run changes nothing |
| 4 | `add`, `rename`, `remove` call it | test Site |
| 5 | Export stamp, signed Release | a commit every night |
| 6 | Worker reads `repo_status`, new metrics, worker tag bump | `/metrics` |
| 7 | Rules, tests, Viktor's notify group setting | a test refusal reaches Slack |
| 8 | Docs, constitution, glossary | |

Spec: fleet manager `specs/002-ha-reset-backups`, User Stories 6 and 7.
