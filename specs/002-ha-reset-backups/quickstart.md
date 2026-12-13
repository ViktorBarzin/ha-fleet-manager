# Quickstart: prove reset, golden base and backups

Run these on the simulated Box (infra doc, "Testing with a simulated box", Site `sim1`) before ha1. Each step names the requirement IDs it proves.

## Prerequisites

- `stacks/garage` has the bucket, `stacks/ha-fleet-backups` is applied, and `stacks/ha-fleet` has made `sim1`'s store login.
- The playbook Release with `fleet-reset`, the listener, the export timer and the new `ha-bootstrap` is signed on `main`.
- The fleet manager and a worker image with the new CLI are deployed.
- `sim1` is armed and installed after those changes, so its bundle has the new fields.

## 1. Golden base

1. In any Home Assistant, add a dashboard named "Golden check". Make an encrypted backup and download it with its key.
2. On the devvm, run `homelab fleet golden save <file>` and type the key and the owner login. Expected: the store has `golden/current.json`, and within 10 minutes `/base` shows the sha256. (`golden.save`, `golden.shown`)
3. Arm and install `sim1`. Expected:
   - The "Golden check" dashboard is there. (`golden.base-of-provisioning`)
   - The Site's admin login works. The golden owner login fails, and so does a long-lived token made in the golden Home Assistant. (`golden.no-shared-logins`)
   - While the restore runs, `GET /api/onboarding` through the public hostname answers 404, not the onboarding steps. (`golden.never-open`)
   - The Box history shows `provisioned` with the golden sha256.

## 2. Backups

1. Wait for Sunday 02:00 site time, or press "Back up now with automatic settings" in Home Assistant. Expected: the store has a file under `sites/sim1/`. Home Assistant's Backups page lists it, and nothing from another Site. (`backup.weekly-full`, `backup.own-folder`)
2. Downloading the file and opening it without the Site key fails. (`backup.encrypted-per-site`)
3. Change a setting, then restore the backup from Home Assistant's Backups page. Expected: the setting is back. (`backup.restore-in-ha`, `outcome.restore-without-us`)
4. Show logins on the Site page reveals the store URL, the Site's store login and the key. (`backup.settings-shown`)
5. With `sim1`'s login, PROPFIND another Site's folder through `/sites/`: it shows only `sim1`'s backups. A PUT to `/golden/` is refused. (`backup.own-login`)

## 3. Reset from the fleet manager

1. Change a setting. Press Reset and type `sim1`. Expected history: `reset_started`, `reset_backup`, `reset_wiped`, `provisioned`, within 60 minutes. (`reset.fleet-manager`, `reset.backup-first`, `reset.reprovisions`, `outcome.reset-under-60min`)
2. Press Reset again while one runs. Expected: refused with "reset already running". (`reset.one-at-a-time`)
3. Start a Run, and while it runs press Reset. Expected: `reset_started` comes only after the Run ends, and the old VM never starts again. (`reset.no-overlap`)
4. Restore the pre-Reset backup from Home Assistant. Expected: the changed setting is back. (`outcome.mistaken-reset-undone`)
5. Stop Core over the HAOS shell (`ha core stop`), then press Reset. Expected: `reset_no_backup` with a reason, then `reset_wiped` and `provisioned`. (`reset.no-ha-needed`)

## 4. Reset from Home Assistant

1. As the Site admin, open the "Fleet" dashboard. Press Reset and confirm. Expected: the same history as step 3.1. (`reset.ha-button`)
2. As the Installer, the "Fleet" dashboard is not listed.
3. From the Box host: `curl -X POST -H 'X-Fleet-Reset-Token: wrong' http://192.168.100.1:8124/reset` answers 403. From the Site network, port 8124 does not answer. (`reset.ha-token`)

## 5. Config export

1. Change an automation and run `sudo systemctl start fleet-config-export`. Expected: one commit in `ha-fleet/site-sim1` under `ha-config/` with the change, and no `home-assistant_v2.db`, `.storage/auth` or logs. (`config.nightly-export`, `config.leaves-out`)
2. Run it again with no change. Expected: no commit.
3. Make the push fail by breaking the remote URL. Expected: `config_export_failed` in the history. (`config.failure-shown`)

## 6. Alerts

1. Set the bucket quota to 20 MiB for the test. Expected: `HAFleetBackupStoreNearFull` fires once the bucket is past 16 MiB. Put the quota back after. (`backup.alert-near-quota`)
2. Remove the backup location in `sim1`'s Home Assistant. Expected: `HAFleetSiteBackupStale` fires 8 days after the last backup. To shorten the test, run the rule with a 1-minute threshold. (`backup.alert-stale`)
3. In Prometheus, evaluate `HAFleetBackupStatusStale`'s expression with 60 s in place of 3600. Expected: it is true for a moment before each 10-minute poll, and false right after one.
4. Put 5 weekly backups of `sim1` in the store, one made by an earlier instance, and a pre-Reset backup dated 31 days ago. Expected: after the next poll, the 4 newest weekly ones stay, and the pre-Reset one is gone. (`backup.keeps-four`, `backup.pre-reset-30d`)

## 7. No touch after provisioning

On a provisioned Box, start a Run and trace it with `strace -f -e connect`. Expected: no connection to `192.168.100.10` from the Run. (`provision.no-touch-after`)
