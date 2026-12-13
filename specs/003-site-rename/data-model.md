# Data model: Rename a Site

## Rename Request (fleet manager `requests`)

| Field | Value |
|---|---|
| `kind` | `rename` (new in `REQUEST_KINDS`) |
| `slug` | the current slug |
| `args` | `{ "to": "<new slug>" }` |
| `state` | `queued` → `running` → `done` or `failed`, as every Request |

Validation, on the page and again in the worker (`rename.slug-rules`, `rename.slug-free`):
- `to` matches `SLUG_RE` (`src/lib/fleet.ts`, from infra `fleetSlugRe`);
- `to` differs from `slug`;
- `to` is not a Site in `site_status` and not a row in `planned_sites`;
- `slug` is a Site in `site_status`.
- A plan or an enroll of a free slug is refused while it is the `to` of a `queued` or `running` rename, or of an unfinished rename whose rows have not moved and whose old slug is still a Site.
- Exception for "Finish rename" (`rename.resume`): a pair equal to the newest `failed` rename Request's old and new slug is accepted, whichever of the two `site_status` holds by then.

## Rows that move from the old slug to the new one (`rename.history`)

Run by the status store inside the poll's transaction, before it stores the poll, for each rename that moved the Site in the fleet and whose old slug is absent from the poll and whose new slug is present. A rename moved the Site when it is `done`, or `failed` after changing something (not `refused:` or `not run:` by the worker, not stopped at step 1, and not refused by the CLI before step 1: exit code 1 with no `failed at step` line) and the poll confirms the pair: the new slug's row has `renamed_from` equal to the old slug, or the new slug has no stored row and has the `serial` the old slug's stored row has. A rename no Request records (one run with `homelab fleet rename` at the devvm) moves too when the new slug's row has `renamed_from` equal to the old slug; the Service tag alone does not confirm it, since a Box retired and enrolled again under another slug has the same one. A devvm rename that finishes between two polls is therefore not moved. For a rename it moves, the status store inserts a rename Request for it, `requested_by` `homelab fleet`, `args` `{to, from}`: `failed` while the new slug's row has `renamed_from`, `done` once it has neither `renamed_from` nor `renaming_to`. That `done` Request also ends a stopped rename whose rows moved, when the poll shows the new slug without `renamed_from`. The move runs once per rename: it sets `args.from` on the rename Request, and a rename with `args.from` moves nothing again, so a later Site planned or enrolled under the old slug keeps its own rows. A Finish rename of a pair whose rows an earlier attempt already moved (no done rename of the pair in between) moves only its own Request row. A row an old browser tab writes under the old slug after the move stays there.

| Table | Key | Move |
|---|---|---|
| `site_status` | `slug` PK | update; if a row for the new slug was already written by a poll, keep the old row's history cursor and delete the new one first |
| `box_events` | `(slug, id)`, unique `(slug, at, kind, message)` | delete new-slug rows that duplicate an old-slug row, then update |
| `requests` | `slug` | update every row, the rename Request too; its `args.to` keeps the new slug and the output names both |
| `reveals` | `slug` | update |
| `planned_sites` | `slug` PK | update if present, replacing a plan under the new slug |
| `site_photos` | `slug` PK | delete a photo under the new slug, such as one a removed Site left, then update |

The old slug's page finds the rename by `requests.kind = 'rename'` and `args.from` (added at the move) and links to `args.to` (`rename.old-page`), until a new Site or plan holds the old slug.

## Fleet parts the CLI renames

| Part | Old | New | Step |
|---|---|---|---|
| Site list `secret/ha-fleet/_sites` | key `<old>`, then `renaming_to: <new>` | key `<new>`, same value, `renamed_from: <old>` until step 11 | 2, 6, 11 |
| Terraform state | `[<old>]`, `[<old>/<gen>]` | `[<new>]`, `[<new>/<gen>]`; `gitea_repository_file` removed and recreated | 5 |
| Site secrets `secret/ha-fleet/<slug>`, logins `secret/ha-fleet-login/<slug>` | old path | new path, written by the apply with the same values | 7 |
| Recovery key `secret/ha-fleet/_recovery/<slug>` | old path | copied with check-and-set, read back, then the old path destroyed | 2, 11 |
| Forgejo repo | `site-<old>` | `site-<new>`, in place | 7 |
| Tunnel name, DNS name, ingress hostname | `<prefix><old>.<domain>` | `<prefix><new>.<domain>`, in place | 7 |
| Headscale node | `fleet-<old>`, and offline leftovers | `fleet-<new>`; leftovers deleted | 4 |
| Box bundle `/etc/ha-fleet/bundle.json` | `slug`, `hostname`, `site_repo_ssh` | new values, `site_repo_ssh_prev` = old URL until step 10 | 3, 10 |
| Box Linux hostname, `/etc/hosts` | `<old>` | `<new>` | 3 |
| Boot server `entries.slug`, `events.slug` | `<old>` | `<new>`, state unchanged | 8 |

Steps are numbered as in [contracts/interfaces.md](contracts/interfaces.md).
