# Quickstart: prove a rename on the simulated Box

Run after every part is deployed: the Release on the Boxes, fleet-boot, the `homelab` CLI in the worker image, and the fleet manager. The simulated Box is `sim1` (infra `stacks/ha-fleet-sim`, infra doc "Testing with a simulated box").

## Unit and integration tests

```sh
# ha-fleet/fleet
python3 -m unittest discover tests            # fleet-ops rename, the fetch fallback
# infra
go test ./cli/... -run 'Rename|Slug'          # step skipping, refusals, state addresses
# fleet-boot
bun run test                                  # PATCH keeps state and token
# this repo, with a throwaway Postgres
bun run check && bun run build && bun run typecheck
TEST_DATABASE_URL=<admin url> bun run test && TEST_DATABASE_URL=<admin url> bun run test:e2e
```

Each test names the requirement ID it covers.

## End to end on `sim1`

1. Note the address, `fleet status` row, Box event count and photo of `sim1`.
2. In the fleet manager, open `sim1`, choose Rename, enter `sim2`, type `sim1`, queue it.
3. Expect the Request `done` within 10 minutes (`outcome.rename-under-10min`).
4. Check, each with its own command:
   - `homelab fleet status` lists `sim2` online with the new hostname and no `sim1`;
   - `curl` of the new address answers 200, the old one does not resolve to the Box;
   - `vault kv get secret/ha-fleet/sim2`, `secret/ha-fleet-login/sim2`, `secret/ha-fleet/_recovery/sim2` read; the `sim1` paths are absent;
   - Forgejo has `ha-fleet/site-sim2` with the old commits, and no `site-sim1`;
   - on the Box: `hostname` is `sim2`, `tailscale status` shows `fleet-sim2`, `bundle.json` has no `site_repo_ssh_prev`;
   - the boot server entry for the serial has slug `sim2` and state `ready`;
   - the `sim2` page shows the old events, Requests and photo; `/sites/sim1` links to `sim2`.
5. Press "Apply config now" on `sim2` and expect the Run `ok`.
6. Sign in to Home Assistant at the new address with the Site's admin login (`outcome.ha-same`).
7. Reboot the Box and check `hostname` is still `sim2`.

## Resume

1. Rename `sim2` back to `sim1`. When the Request output shows step 5, kill the `homelab fleet rename` process in the worker container (`kubectl -n ha-fleet-ops exec deploy/ha-fleet-worker -c worker -- kill <pid>`). Deleting the pod does not stop it: the worker waits up to 1860 s for the Request in hand.
2. Check the Request is `failed` and names the step, and that `homelab tf plan ha-fleet` and an "Apply config now" on another Site are refused with the rename message (`rename.mark-blocks-applies`).
3. On the Box, check `fleet-pull` fetches and the Box answers `fleet-ops status` under `homelab fleet status`.
4. Press "Finish rename" on the Site page; expect the rename to finish.
