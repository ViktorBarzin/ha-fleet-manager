---
status: draft
plan: true
---

# Rename a Site from the fleet manager

A Site keeps the slug it was enrolled with. This plan lets a Fleet admin rename it in one Request, with the Box online and Home Assistant unchanged.

<p class="swatches"><span style="--c:#d0bfff">Fleet admins</span> <span style="--c:#b2f2bb">the fleet</span> <span style="--c:#ffd8a8">outside service</span></p>

## What the rename touches

The worker runs one CLI verb. The CLI changes each part, and the Box changes its own names.

```excalidraw
[
  {"type": "rectangle", "id": "admin", "x": 0, "y": 0, "width": 200, "height": 80, "backgroundColor": "#d0bfff", "label": {"text": "Fleet admin\nRename card", "fontSize": 16}},
  {"type": "rectangle", "id": "fm", "x": 0, "y": 160, "width": 200, "height": 90, "backgroundColor": "#d0bfff", "label": {"text": "Fleet manager\nworker: moves rows", "fontSize": 16}},
  {"type": "rectangle", "id": "cli", "x": 330, "y": 160, "width": 220, "height": 90, "backgroundColor": "#b2f2bb", "label": {"text": "homelab fleet rename\n11 steps, rerunnable", "fontSize": 16}},
  {"type": "rectangle", "id": "box", "x": 700, "y": 0, "width": 290, "height": 90, "backgroundColor": "#b2f2bb", "label": {"text": "Box: fleet-ops rename\nbundle, hostname, tailnet", "fontSize": 16}},
  {"type": "rectangle", "id": "tf", "x": 700, "y": 130, "width": 290, "height": 90, "backgroundColor": "#d3f9d8", "label": {"text": "Site list + state move\nthen apply", "fontSize": 16}},
  {"type": "rectangle", "id": "cf", "x": 700, "y": 290, "width": 135, "height": 80, "backgroundColor": "#ffd8a8", "label": {"text": "Cloudflare\ntunnel, DNS", "fontSize": 16}},
  {"type": "rectangle", "id": "fj", "x": 855, "y": 290, "width": 135, "height": 80, "backgroundColor": "#e9ecef", "label": {"text": "Forgejo\nsite repo", "fontSize": 16}},
  {"type": "rectangle", "id": "boot", "x": 330, "y": 330, "width": 220, "height": 90, "backgroundColor": "#e9ecef", "label": {"text": "Boot server\nslug only, no re-arm", "fontSize": 16}},
  {"type": "rectangle", "id": "hs", "x": 330, "y": 0, "width": 220, "height": 80, "backgroundColor": "#e9ecef", "label": {"text": "Headscale node", "fontSize": 16}},
  {"type": "arrow", "start": {"id": "admin"}, "end": {"id": "fm"}, "strokeColor": "#6741d9", "label": {"text": "Request", "fontSize": 14}},
  {"type": "arrow", "start": {"id": "fm"}, "end": {"id": "cli"}, "strokeColor": "#495057"},
  {"type": "arrow", "start": {"id": "cli"}, "end": {"id": "box"}, "strokeColor": "#495057"},
  {"type": "arrow", "start": {"id": "cli"}, "end": {"id": "tf"}, "strokeColor": "#495057"},
  {"type": "arrow", "start": {"id": "cli"}, "end": {"id": "hs"}, "strokeColor": "#495057"},
  {"type": "arrow", "start": {"id": "cli"}, "end": {"id": "boot"}, "strokeColor": "#495057"},
  {"type": "arrow", "start": {"id": "tf"}, "end": {"id": "cf"}, "strokeColor": "#495057"},
  {"type": "arrow", "start": {"id": "tf"}, "end": {"id": "fj"}, "strokeColor": "#495057"}
]
```

## The order

Each step skips itself when it is done. "Finish rename" completes a stopped rename.

```excalidraw
[
  {"type": "rectangle", "id": "a", "x": 0, "y": 0, "width": 180, "height": 100, "backgroundColor": "#b2f2bb", "label": {"text": "1-2 Box answers,\nmark Site, copy key", "fontSize": 15}},
  {"type": "rectangle", "id": "b", "x": 210, "y": 0, "width": 180, "height": 100, "backgroundColor": "#b2f2bb", "label": {"text": "3-4 Box names,\nold repo URL kept", "fontSize": 15}},
  {"type": "rectangle", "id": "c", "x": 420, "y": 0, "width": 180, "height": 100, "backgroundColor": "#b2f2bb", "label": {"text": "5-7 state move,\nSite list, apply", "fontSize": 15}},
  {"type": "rectangle", "id": "d", "x": 630, "y": 0, "width": 180, "height": 100, "backgroundColor": "#b2f2bb", "label": {"text": "8-9 boot entry,\nwait for 200", "fontSize": 15}},
  {"type": "rectangle", "id": "e", "x": 840, "y": 0, "width": 180, "height": 100, "backgroundColor": "#b2f2bb", "label": {"text": "10-11 drop old URL\nand old key", "fontSize": 15}},
  {"type": "arrow", "start": {"id": "a"}, "end": {"id": "b"}, "strokeColor": "#495057"},
  {"type": "arrow", "start": {"id": "b"}, "end": {"id": "c"}, "strokeColor": "#495057"},
  {"type": "arrow", "start": {"id": "c"}, "end": {"id": "d"}, "strokeColor": "#495057"},
  {"type": "arrow", "start": {"id": "d"}, "end": {"id": "e"}, "strokeColor": "#495057"},
  {"type": "text", "x": 420, "y": 115, "text": "address down 1-2 min", "fontSize": 14, "strokeColor": "#495057"},
  {"type": "text", "x": 0, "y": 115, "text": "from the mark to step 6: every other apply is refused", "fontSize": 14, "strokeColor": "#495057"}
]
```

## What stays and what changes

| Part | After the rename |
|---|---|
| Home Assistant, its users, the Site logins | unchanged |
| Tunnel, token, passwords, deploy key material | same, under the new slug |
| Address | `<prefix><new>.<domain>`; the old one stops |
| Site repo | renamed, history kept |
| Box hostname, tailnet name | `<new>`, `fleet-<new>`, kept across reboots |
| Fleet manager history | moved to the new slug; the old page links to it |
| Boot server entry | new slug, same state |
| Deploy key title | `Box deploy key` for every Site, so a rename leaves the key alone |

## Delivery

| # | Part | Ship |
|---|---|---|
| 1 | `ha-fleet/fleet` | signed Release; both Boxes report it |
| 2 | fleet-boot | PATCH, push to master |
| 3 | infra | stack changes applied once, then `homelab fleet rename`, CLI release |
| 4 | fleet manager | Request kind, card, row move; worker tag bump |
| 5 | `sim1` | rename, resume test, reboot test |
| 6 | first real Site | rename to the agreed name |
