# Quickstart: prove reset, golden base and backups

Run these on the simulated Box (infra doc, "Testing with a simulated box", Site `sim1`) before ha1. Each step names the requirement IDs it proves.

## Prerequisites

- `stacks/garage` has the bucket, and `stacks/ha-fleet-backups` and `stacks/ha-fleet` are applied from an admin checkout.
- The playbook Release with `fleet-reset`, the listener, the export timer and the new `ha-bootstrap` is signed on `main`.
- The fleet manager and a worker image with the new CLI are deployed.
- `sim1` is armed and installed after those changes, so its bundle has the new fields.

## 1. Golden base

1. In any Home Assistant, add a dashboard named "Golden check". Make an encrypted backup and download it with its key.
2. Upload it on `/base` with the key and the owner login. Expected: the page shows its sha256 and `golden/current.json` exists in the store. (`golden.upload`)
3. Arm and install `sim1`. Expected:
   - The "Golden check" dashboard is there. (`golden.base-of-provisioning`)
   - The Site's admin login works, and the golden owner login fails. (`golden.no-shared-logins`)
   - The Box history shows `provisioned` with the golden sha256.

## 2. Backups

1. Wait for 02:00 site time, or press "Back up now with automatic settings" in Home Assistant. Expected: the store has a file under `sites/sim1/`. Home Assistant's Backups page lists it, and nothing from another Site. (`backup.nightly-full`, `backup.own-folder`)
2. Downloading the file and opening it without the Site key fails. (`backup.encrypted-per-site`)
3. Change a setting, then restore the backup from Home Assistant's Backups page. Expected: the setting is back. (`backup.restore-in-ha`, `outcome.restore-without-us`)
4. Show logins on the Site page reveals the store URL, the login and the key. (`backup.settings-shown`)

## 3. Reset from the fleet manager

1. Change a setting. Press Reset and type `sim1`. Expected history: `reset_started`, `reset_backup`, `reset_wiped`, `provisioned`, within 60 minutes. (`reset.fleet-manager`, `reset.backup-first`, `reset.reprovisions`, `outcome.reset-under-60min`)
2. Press Reset again while one runs. Expected: refused with "reset already running". (`reset.one-at-a-time`)
3. Restore the pre-Reset backup from Home Assistant. Expected: the changed setting is back. (`outcome.mistaken-reset-undone`)
4. Stop Core over the HAOS shell (`ha core stop`), then press Reset. Expected: `reset_no_backup` with a reason, then `reset_wiped` and `provisioned`. (`reset.no-ha-needed`)

## 4. Reset from Home Assistant

1. As the Site admin, open the "Fleet" dashboard. Press Reset and confirm. Expected: the same history as step 3.1. (`reset.ha-button`)
2. As the Installer, the "Fleet" dashboard is not listed.
3. From the Box host: `curl -X POST -H 'X-Fleet-Reset-Token: wrong' http://192.168.100.1:8124/reset` answers 403. From the Site network, port 8124 does not answer. (`reset.ha-token`)

## 5. Config export

1. Change an automation and run `sudo systemctl start fleet-config-export`. Expected: one commit in `ha-fleet/site-sim1` under `ha-config/` with the change, and no `home-assistant_v2.db`, `.storage/auth` or logs. (`config.nightly-export`, `config.leaves-out`)
2. Run it again with no change. Expected: no commit.
3. Make the push fail by breaking the remote URL. Expected: `config_export_failed` in the history. (`config.failure-shown`)

## 6. Alerts

1. Set the bucket quota to 20 MiB for the test. Expected: `HaFleetBackupStoreNearFull` fires once the bucket is past 16 MiB. Put the quota back after. (`backup.alert-near-quota`)
2. Remove the backup location in `sim1`'s Home Assistant. Expected: `HaFleetSiteBackupStale` fires 36 h after the last backup. To shorten the test, run the rule with a 1-minute threshold. (`backup.alert-stale`)

## 7. No touch after provisioning

On a provisioned Box, start a Run and trace it with `strace -f -e connect`. Expected: no connection to `192.168.100.10` from the Run. (`provision.no-touch-after`)
