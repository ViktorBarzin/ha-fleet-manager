# Interfaces: Rename a Site

## `homelab fleet rename <old> <new>` (infra CLI)

Renames one Site. Exit 0 when every step is done. On a failure it prints `<old>: failed at step <n> (<name>): <reason>` and `run the same command again to finish`, and exits 1.

Refused before any change, exit 1 (`rename.slug-rules`, `rename.slug-free`, `rename.single-tunnel`, `rename.box-first`):
- `<new>` breaks `fleetSlugRe`, or equals `<old>`;
- neither `<old>` nor `<new>` is in `_sites`, or both are;
- `<new>` is in `_sites` but its `renamed_from` is not `<old>` (`rename.pair-checked`);
- `_sites[<old>]` has a `renaming_to` other than `<new>`, or another Site has a `renaming_to`;
- the Site has more than one tunnel;
- the Box does not answer `fleet-ops status` over the tailnet.

Each step checks whether it is already done and then skips it (`rename.resume`). When `_sites[<new>].renamed_from` is `<old>`, steps 2 to 6 count as done.

| # | Step | Done when |
|---|---|---|
| 1 | Find the Box by `fleet-<old>` or `fleet-<new>` and run `fleet-ops status` | it answers |
| 2 | Write `renaming_to: <new>` into `_sites[<old>]` with check-and-set, then copy `secret/ha-fleet/_recovery/<old>` to `.../<new>` with check-and-set | the mark is set and the new path holds the same value; an absent old path is fine |
| 3 | `fleet-ops rename` with the new slug, hostname and repo URL, and the old repo URL as previous | the verb prints the new slug |
| 4 | Rename the Headscale node to `fleet-<new>`, delete offline `fleet-<old>` nodes | its given name is `fleet-<new>`, no `fleet-<old>` node |
| 5 | Claim `stack:ha-fleet`, then `state mv` every address keyed `<old>` or `<old>/<gen>` to the `<new>` key, and `state rm` the old `gitea_repository_file` | `state list` has no `<old>` address |
| 6 | Write `_sites` with check-and-set: the old value under `<new>` with `renamed_from: <old>` and no `renaming_to`, `<old>` removed | `_sites` holds `<new>` and not `<old>` |
| 7 | `homelab tf apply ha-fleet` | apply exits 0 |
| 8 | `PATCH /api/admin/entries/<serial>` on the boot server; an entry that is armed and unclaimed also gets a new bundle for `<new>` through the PUT a tunnel rotation uses | the entry's slug is `<new>`, and an armed entry's bundle names `<new>` |
| 9 | Wait for `https://<prefix><new>.<domain>/manifest.json` to answer 200 or 502, three times in a row, at most 3 minutes. 502 means the tunnel reaches the Box and Home Assistant does not answer, which a rename does not fix | 200 or 502 three times |
| 10 | Check that the Forgejo repo `site-<new>` exists, then `fleet-ops rename` again with no previous URL | the bundle has no `site_repo_ssh_prev` |
| 11 | Read `.../_recovery/<new>`, destroy `.../_recovery/<old>`, remove `renamed_from` from `_sites[<new>]` | the old path is absent and the field is gone |

The presence claim from step 5 holds through step 7 and is released on every exit. The claim is advisory; the `renaming_to` mark is what stops other applies.

While any Site has `renaming_to`:
- `applyFleet` refuses: `a rename of <old> to <new> is unfinished; finish it with homelab fleet rename <old> <new>`;
- the stack's precondition on `forgejo_organization.ha_fleet` fails every plan with the same message, so CI and `homelab tf apply ha-fleet` stop too;
- `siteNodes(<old>)` also matches `fleet-<new>`.

## `fleet-ops rename` (Box, `ha-fleet/fleet` `tools/fleet-ops`)

Reached as `sudo -n /usr/local/sbin/fleet-ops rename` through `tools/fleet-ops-ssh`, with a sudoers line in `roles/base`. Reads one JSON object on stdin:

```json
{"slug": "site-b", "hostname": "site-b.example.org", "site_repo_ssh": "ssh://git@git.example.org/ha-fleet/site-site-b.git", "site_repo_ssh_prev": "ssh://git@git.example.org/ha-fleet/site-site-a.git"}
```

- Checks each value's form: slug against the slug pattern, hostname as a DNS name, the repo URLs as `ssh://git@<host>/ha-fleet/site-<slug>.git`. A bad value changes nothing and exits 1.
- Writes `bundle.json` atomically (temp file in the same directory, `fsync`, rename), mode 0600, keeping every other field. It takes no Run lock: a Run reads the bundle once, at its start.
- `site_repo_ssh_prev` absent from the input removes it from the bundle.
- Runs `hostnamectl set-hostname <slug>`, rewrites the `127.0.1.1` line of `/etc/hosts`, and runs `tailscale set --hostname=fleet-<slug>`.
- Prints `{"slug": "<slug>"}`. Running it twice with the same input gives the same result.

`site.yml` fetches from `bundle.site_repo_ssh` with `ignore_errors: true`, and, when that fetch `is failed` and `bundle.site_repo_ssh_prev` is set, from the previous URL (`rename.recoverable`). The `base` role writes `preserve_hostname: true` for cloud-init.

## Infra stack changes (shipped before the verb)

- `forgejo_deploy_key.site` title `Box deploy key`, the same for every Site.
- `vault_kv_secret_v2.site` and `.login`: `lifecycle { create_before_destroy = true }`.
- `forgejo_organization.ha_fleet`: a precondition that no Site in `_sites` has `renaming_to`.

## `PATCH /api/admin/entries/<serial>` (fleet-boot)

Admin token only. Body `{"slug": "<new>"}`, checked against the slug pattern. Sets `entries.slug`, sets `events.slug` to the new slug for every event of that serial, and adds an event `renamed` with the detail `<old> -> <new>`. Leaves `state`, `install_token`, the bundle and every timestamp unchanged (`rename.boot-entry`). 404 for an unknown serial; 200 with the entry as GET shows it. Running it again with the same slug adds no event.

## Fleet manager

- **Request kind `rename`**: `slug` is the current slug, `args` is `{"to": "<new>"}`. It is queued through `enqueueDomainChange`, whose lock and in-progress check include `rename`. The worker runs `homelab fleet rename <slug> <to>` with no shell. `rename` is in `POLL_AFTER`.
- **Site page**: a Rename card with two fields, "New slug" and "Type <current slug> to confirm", and a button that queues the Request. The page shows the refusals of `rename.slug-rules` and `rename.slug-free` under the field.
- **Finish rename**: when the newest rename Request that names this Site, as `slug`, `args.from` or `args.to` (`args.to` only once its rows moved), is `failed` after changing something, the Site page shows "Finish rename to <new>". It queues the same pair again; the page's checks accept a pair that matches that failed Request. A failure that changed nothing (`refused:`, `not run:`, step 1, or exit 1 with no `failed at step` line) shows its reason on the old slug's page and keeps the Rename card.
- **Old slug page**: "This Site was renamed to <new>", linking to `/sites/<new>` (`rename.old-page`).
- **Status store**: in the poll's transaction and before storing it, moves the rows of each `done` rename, and each `failed` one that changed something and that the poll confirms (the new slug's `renamed_from` is the old slug, or the new slug is new and has the old slug's Service tag), whose old slug is absent from the poll and whose new slug is present, once per rename; it never deletes them (`rename.history-kept`). A rename that no Request records, such as one run at the devvm, moves only when the new slug's `renamed_from` is the old slug (the Service tag alone also matches a Box retired and enrolled again under another slug), and gets a rename Request by `homelab fleet`: `failed` while `renamed_from` is set, `done` once it is gone.

## Who blocks what (`rename.mark-blocks-applies`)

- The CLI and the stack precondition refuse every other apply while any Site has `renaming_to` (steps 2 to 6). After step 6 the state and the site list agree, so other applies are safe and run.
- The fleet manager refuses other Site-changing Requests only while a rename Request is `queued` or `running`. It keeps no "unfinished" state of its own: a stopped rename is a `failed` Request, and the Site page offers "Finish rename" for the newest failed rename of that Site that changed something. A CLI refusal caused by the mark reaches the admin as the failed Request's output.
- The row move runs once per pair: a Finish Request of a pair whose rows already moved moves nothing more.
