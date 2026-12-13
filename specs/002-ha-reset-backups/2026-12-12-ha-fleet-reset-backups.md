---
status: draft
plan: true
---

# Reset a Box's Home Assistant, and back it up off the Box

A Box's Home Assistant can break, and nothing backs it up today. With this plan, a Fleet admin or a client can reset it to the base we ship. Anyone can restore a weekly backup from Home Assistant.

<p class="swatches"><span style="--c:#a5d8ff">people</span> <span style="--c:#d0bfff">Fleet admins</span> <span style="--c:#b2f2bb">the fleet</span> <span style="--c:#ffd8a8">store</span> <span class="deny">denied</span></p>

## The whole system

Each Box sends backups to one store on our server. Each Site sees only its own folder.

```excalidraw
[
  {"type": "rectangle", "id": "client", "x": 30, "y": -150, "width": 200, "height": 80, "backgroundColor": "#a5d8ff", "label": {"text": "Client", "fontSize": 18}},
  {"type": "rectangle", "id": "boxzone", "x": 0, "y": 0, "width": 470, "height": 390, "strokeStyle": "dashed", "strokeColor": "#868e96", "strokeWidth": 1, "backgroundColor": "transparent"},
  {"type": "text", "x": 14, "y": 10, "text": "Box at a Site", "fontSize": 20, "strokeColor": "#495057"},
  {"type": "rectangle", "id": "ha", "x": 30, "y": 60, "width": 200, "height": 90, "backgroundColor": "#b2f2bb", "label": {"text": "Home Assistant VM\nReset button", "fontSize": 16}},
  {"type": "rectangle", "id": "host", "x": 30, "y": 260, "width": 410, "height": 100, "backgroundColor": "#d3f9d8", "label": {"text": "Box host: fleet-reset, reset listener,\nprovisioning, nightly config export", "fontSize": 16}},
  {"type": "arrow", "start": {"id": "client"}, "end": {"id": "ha"}, "strokeColor": "#1971c2", "label": {"text": "uses, restores", "fontSize": 14}},
  {"type": "arrow", "start": {"id": "ha"}, "end": {"id": "host"}, "strokeColor": "#495057", "label": {"text": "Reset + token", "fontSize": 14}},
  {"type": "rectangle", "id": "devvm", "x": 640, "y": -150, "width": 340, "height": 80, "backgroundColor": "#d0bfff", "label": {"text": "devvm: golden save", "fontSize": 16}},
  {"type": "rectangle", "id": "store", "x": 640, "y": 40, "width": 340, "height": 130, "backgroundColor": "#ffd8a8", "label": {"text": "Backup store, 10 GiB\nsites/<slug>/  golden/", "fontSize": 16}},
  {"type": "rectangle", "id": "repo", "x": 640, "y": 230, "width": 340, "height": 70, "backgroundColor": "#e9ecef", "label": {"text": "Site repo: config history", "fontSize": 16}},
  {"type": "rectangle", "id": "fm", "x": 640, "y": 360, "width": 340, "height": 90, "backgroundColor": "#d0bfff", "label": {"text": "Fleet manager + worker\nReset, prune, alerts", "fontSize": 16}},
  {"type": "arrow", "start": {"id": "devvm"}, "end": {"id": "store"}, "strokeColor": "#6741d9", "label": {"text": "golden/", "fontSize": 14}},
  {"type": "arrow", "start": {"id": "ha"}, "end": {"id": "store"}, "strokeColor": "#2f9e44", "label": {"text": "weekly backup, own login", "fontSize": 14}},
  {"type": "arrow", "start": {"id": "host"}, "end": {"id": "repo"}, "strokeColor": "#495057", "label": {"text": "01:30 export", "fontSize": 14}},
  {"type": "arrow", "start": {"id": "fm"}, "end": {"id": "host"}, "strokeColor": "#6741d9", "label": {"text": "fleet-ops reset", "fontSize": 14}}
]
```

## One Reset

A Reset holds the Run lock from start to end. A backup counts only when the store holds it.

```excalidraw
[
  {"type": "rectangle", "id": "s1", "x": 0, "y": 0, "width": 200, "height": 100, "backgroundColor": "#d0bfff", "label": {"text": "1. Reset asked\nfleet manager or HA", "fontSize": 16}},
  {"type": "rectangle", "id": "s2", "x": 270, "y": 0, "width": 200, "height": 100, "backgroundColor": "#b2f2bb", "label": {"text": "2. Back up to store\nat most 15 min", "fontSize": 16}},
  {"type": "rectangle", "id": "s3", "x": 540, "y": 0, "width": 200, "height": 100, "backgroundColor": "#b2f2bb", "label": {"text": "3. Stop VM,\ndelete its disk", "fontSize": 16}},
  {"type": "rectangle", "id": "s4", "x": 810, "y": 0, "width": 200, "height": 100, "backgroundColor": "#b2f2bb", "label": {"text": "4. Provision: Site\nadmin, golden, logins", "fontSize": 16}},
  {"type": "arrow", "start": {"id": "s1"}, "end": {"id": "s2"}, "strokeColor": "#495057"},
  {"type": "arrow", "start": {"id": "s2"}, "end": {"id": "s3"}, "strokeColor": "#495057"},
  {"type": "arrow", "start": {"id": "s3"}, "end": {"id": "s4"}, "strokeColor": "#495057"},
  {"type": "text", "x": 270, "y": 115, "text": "no backup made: the Reset goes on", "fontSize": 14, "strokeColor": "#495057"}
]
```

## Who reaches what in the store

| Login | Path | Access |
|---|---|---|
| `site-<slug>-v<N>` | `sites/<slug>/` | read, write |
| `site-<slug>-v<N>` | another Site's folder | denied |
| any Site login | `golden/` | read |
| `admin` (worker, devvm) | everything | read, write |

## Rules

| Rule | Value |
|---|---|
| Weekly backup | Sunday 02:00 site time, encrypted with the Site key |
| Kept | 4 weekly per Site; pre-Reset 30 days |
| Alerts | store above 80%; Site backup older than 8 days; worker read older than 1 h |
| Golden logins | owner renamed to the Site admin, other users deleted, tokens revoked |
| Config export | leaves out database, logs, backups, logins, 2FA, Site key |
| Accepted limit | any Home Assistant user can start a Reset through the API |
