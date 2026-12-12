# Feature Specification: Home Assistant reset, golden base and backups

**Feature Branch**: `002-ha-reset-backups`

**Created**: 2026-12-12

**Status**: Draft

**Input**: User description: "If Home Assistant is not working or is marked for reinstall, we can completely wipe it. We configure a base Home Assistant image that we ship to users. Users make configurations and do whatever they want, and if they mess up, they can always go back to the original version by resetting. Then, from the backups, we can revive a specific version. Configuration is backed up to our repository; data backups for metrics and such go to our server, 10 GB for all Sites to start, with an alert when we get close."

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Nightly backups off the Box, restored from Home Assistant (Priority: P1)

Every night each Box's Home Assistant makes a full backup and sends it to the fleet's backup store on our server. The store keeps the last 7 nights for each Site. When someone breaks their setup, they open Home Assistant's own Backups page, pick a night, and restore it, with no Fleet admin involved.

**Why this priority**: Nothing backs Home Assistant up today. Each later story needs backups that live off the Box, because a Reset wipes everything on it.

**Independent Test**: Provision a Box and wait for the nightly backup. Change a setting in Home Assistant, then restore last night's backup from its Backups page and see the setting come back.

**Acceptance Scenarios**:

1. **Given** a provisioned Box, **When** the night passes, **Then** the backup store holds a new full backup for that Site, encrypted with that Site's key.
2. **Given** a Site with 7 nightly backups in the store, **When** the next one is made, **Then** the oldest nightly backup of that Site is deleted and the 7 newest stay.
3. **Given** a provisioned Box, **When** someone opens Home Assistant's Backups page, **Then** it lists that Site's backups in the store and no other Site's.
4. **Given** a backup in the store, **When** someone restores it from Home Assistant's Backups page, **Then** Home Assistant comes back as it was when the backup was made.
5. **Given** the store is past 80% of its 10 GiB, **When** the next check runs, **Then** an alert fires that names how full the store is.
6. **Given** a provisioned Site whose newest backup is more than 36 hours old, **When** the next check runs, **Then** an alert fires that names the Site.

---

### User Story 2 - Reset a Box from the fleet manager (Priority: P1)

A Fleet admin opens a Site's page and presses Reset, because Home Assistant is broken or the client asked to start over. The Box first tries to back up Home Assistant to the store, then wipes Home Assistant completely and provisions it again from the base. The Site's logins and address stay the same.

**Why this priority**: This is the way back from a Home Assistant too broken to load. It works without Home Assistant answering.

**Independent Test**: On a test Box, change a setting, press Reset in the fleet manager, wait for it to finish, and sign in with the Site's admin login to a Home Assistant at the base state. Then restore the pre-Reset backup from Home Assistant's Backups page.

**Acceptance Scenarios**:

1. **Given** a Site page, **When** a Fleet admin presses Reset, **Then** the page asks them to type the Site's slug before it queues the Reset.
2. **Given** a queued Reset and a working Home Assistant, **When** the Box runs it, **Then** a full backup goes to the store before anything is wiped.
3. **Given** a queued Reset and a Home Assistant that cannot make a backup, **When** the Box runs it, **Then** the Reset goes ahead, and the fleet manager says no pre-Reset backup was made and why.
4. **Given** a Reset in progress, **When** it finishes, **Then** Home Assistant is at the base state with the Site's own admin and Installer logins, and its nightly backups are set up again.
5. **Given** a Reset in progress, **When** a second Reset is asked for the same Box, **Then** the second one is refused and the page says a Reset is already running.
6. **Given** a Box that is offline, **When** a Fleet admin presses Reset, **Then** the Request waits and runs when the Box comes back, as a Run Request does.

---

### User Story 3 - Golden base (Priority: P2)

A Fleet admin sets up one Home Assistant by hand in its UI the way every new client should get it: dashboards, integrations, defaults. They save it as a backup and upload it in the fleet manager as the golden backup. Every Box provisioned afterwards, new or Reset, starts from that golden backup, then gets its own Site's logins and settings.

**Why this priority**: Without a golden backup, a Reset goes back to a bare Home Assistant, which is still useful. The golden backup makes "go back to the original version" mean the setup we ship.

**Independent Test**: Upload a golden backup that has one dashboard, Reset a test Box, and see that dashboard on the Box with the Site's own logins.

**Acceptance Scenarios**:

1. **Given** the fleet manager's base page, **When** a Fleet admin uploads a backup file and its key, **Then** it becomes the current golden backup and the page shows when it was made and by whom it was uploaded.
2. **Given** a current golden backup, **When** a Box is provisioned, **Then** its Home Assistant starts from the golden backup.
3. **Given** a Box provisioned from the golden backup, **When** anyone tries to sign in with a login that existed only in the golden Home Assistant, **Then** the sign-in fails.
4. **Given** no golden backup saved, **When** a Box is provisioned, **Then** it is provisioned as today, from a fresh Home Assistant.
5. **Given** a new golden backup, **When** it is uploaded, **Then** Boxes already provisioned do not change.
6. **Given** a golden backup that a Box's Home Assistant cannot restore, **When** the Box is provisioned, **Then** provisioning fails with the reason, and the Box page shows it.

---

### User Story 4 - Reset from inside Home Assistant (Priority: P3)

A client's Home Assistant admin who has made a mess presses Reset in Home Assistant, confirms, and gets the base back without calling us.

**Why this priority**: Self-service for clients. The fleet manager Reset already covers every case, including a broken Home Assistant.

**Independent Test**: As a Home Assistant admin on a test Box, press Reset in Home Assistant and confirm. The Box backs up, wipes and provisions as in User Story 2. As the Installer login, see no Reset button.

**Acceptance Scenarios**:

1. **Given** a provisioned Box, **When** a Home Assistant admin opens Home Assistant, **Then** a Reset button is there.
2. **Given** the Installer login or another non-admin user, **When** they open Home Assistant, **Then** no Reset button is shown to them.
3. **Given** a Home Assistant admin presses Reset, **When** they confirm, **Then** the Box does the same Reset as User Story 2.
4. **Given** a request to the Box's reset service without the Site's reset token, **When** it arrives, **Then** the Box refuses it and wipes nothing.

---

### User Story 5 - Config history in the Site's repo (Priority: P3)

Every night the Box copies Home Assistant's configuration into the Site's private git repo, so Fleet admins can see what changed and when.

**Why this priority**: It answers "what did they change before it broke". Restores still go through the backups of User Story 1.

**Independent Test**: Change an automation in Home Assistant, wait a night, and see a commit in the Site's repo with that change.

**Acceptance Scenarios**:

1. **Given** a provisioned Box whose configuration changed since the last export, **When** the night passes, **Then** the Site's repo has one new commit with the changes.
2. **Given** no change since the last export, **When** the night passes, **Then** no commit is made.
3. **Given** an export, **When** a Fleet admin reads the repo, **Then** it holds the configuration files and Home Assistant's UI-made configuration, and no database, logs, backups or Home Assistant login tokens.
4. **Given** an export that fails, **When** a Fleet admin opens the Box page, **Then** its history shows the failure and why.

---

### Edge Cases

- Power is lost in the middle of a Reset, after Home Assistant's disk is deleted: the next Run makes a new disk and provisions it.
- The store is full: the nightly backup fails, Home Assistant reports it on its own Backups page, and the store alert has already fired at 80%.
- A Reset is asked for during the nightly backup: the pre-Reset backup waits for it or fails, and the Reset goes ahead.
- The golden backup was made on a newer Home Assistant than a Box downloads: User Story 3, scenario 6.
- Someone restores a backup made before a Reset: Home Assistant comes back with that backup's settings and logins, which are the Site's own.
- A Box provisioned before this feature, such as ha1, is never provisioned again while its mark exists, so nobody sets its backups up automatically. A Fleet admin sets them up by hand in its Home Assistant from the values the fleet manager shows, or Resets the Box.
- A person removes the Reset button or the backup location from their Home Assistant: it stays removed. The fleet manager Reset still works, and the stale-backup alert fires.

## Requirements *(mandatory)*

### Functional Requirements

- **backup.nightly-full**: A provisioned Box's Home Assistant MUST make a full backup every night and send it to the fleet backup store.
- **backup.keeps-seven**: The store MUST keep the 7 newest nightly backups of each Site and delete older nightly backups of that Site. Backups a person makes by hand are not deleted by this rule.
- **backup.encrypted-per-site**: Every backup in the store MUST be encrypted with its Site's own key, kept in Vault.
- **backup.own-folder**: Each Site's backups MUST live in its own place in the store, and Home Assistant's Backups page on a Box MUST list only that Site's backups.
- **backup.restore-in-ha**: A person MUST be able to restore any of their Site's backups in the store from Home Assistant's own Backups page.
- **backup.quota**: The store MUST hold at most 10 GiB for all Sites together; a write past that MUST fail.
- **backup.alert-near-quota**: An alert MUST fire when the store passes 80% of its quota.
- **backup.alert-stale**: An alert MUST fire when a provisioned Site's newest backup in the store is more than 36 hours old.
- **backup.set-at-provisioning**: Provisioning MUST set the Site's backup location, nightly schedule, retention of 7 and key in Home Assistant.
- **backup.settings-shown**: The fleet manager MUST show a Fleet admin a Site's backup settings, store address, login and key, behind the same reveal as the Site's logins.
- **reset.fleet-manager**: A Fleet admin MUST be able to queue a Reset of a Box from its Site page after typing the Site's slug.
- **reset.no-ha-needed**: A Reset MUST complete when Home Assistant does not answer.
- **reset.backup-first**: Before it wipes, a Reset MUST try to make a full backup to the store and wait at most 15 minutes for it. If no backup is made, the Reset MUST go ahead and record why.
- **reset.wipes-all**: A Reset MUST delete all of Home Assistant on the Box: its configuration, history, add-ons and the backups kept on the Box. Backups in the store stay.
- **reset.reprovisions**: After the wipe, the Box MUST provision Home Assistant again from the current golden backup, or from a fresh Home Assistant when none is saved, with the Site's existing logins.
- **reset.one-at-a-time**: A Box MUST run at most one Reset at a time and refuse another while one runs.
- **reset.reports**: The fleet manager MUST show a Reset's steps as they happen: pre-Reset backup made or not and why, wiped, provisioned, failed and why.
- **reset.ha-button**: Provisioning MUST add a Reset button to Home Assistant that only Home Assistant admins see, and that asks for confirmation before it resets.
- **reset.ha-token**: The Box MUST reset from inside Home Assistant only on a request that carries the Site's reset token, and MUST accept such requests only from the Home Assistant VM.
- **golden.upload**: A Fleet admin MUST be able to upload a golden backup and its key in the fleet manager; the newest upload is the current golden backup.
- **golden.private**: Only the fleet's Boxes and Fleet admins MUST be able to read the golden backup.
- **golden.base-of-provisioning**: Provisioning MUST start Home Assistant from the current golden backup when one is saved.
- **golden.site-values-on-top**: After restoring the golden backup, provisioning MUST set the Site's own admin and Installer logins, country, reverse proxy and ban settings, backup settings and reset token.
- **golden.no-shared-logins**: No login that exists in the golden Home Assistant MUST keep working on a provisioned Box.
- **golden.existing-unchanged**: Uploading a golden backup MUST NOT change Boxes already provisioned.
- **config.nightly-export**: A provisioned Box MUST export Home Assistant's configuration to the Site's private repo every night, as one commit when something changed and none otherwise.
- **config.leaves-out**: The export MUST leave out the database, logs, backups and Home Assistant's login tokens and login store.
- **config.read-only**: The export MUST only read Home Assistant and MUST work while the Box is marked provisioned.
- **config.failure-shown**: A failed export MUST show in the Box's history with its reason.
- **provision.no-touch-after**: While a Box is marked provisioned, no Run MUST contact Home Assistant; a Reset and the nightly export are the only actions that reach it.

### Key Entities

- **Golden backup**: one Home Assistant backup file and its key, uploaded by a Fleet admin; the current one is the base of every provisioning. Keeps when it was made and who uploaded it.
- **Site backup**: a full, encrypted Home Assistant backup of one Site in the backup store; nightly or pre-Reset.
- **Backup store**: the fleet's one store on our server for every Site's backups; 10 GiB for all Sites together.
- **Reset**: a Request to wipe a Box's Home Assistant and provision it again; asked from the fleet manager or from inside Home Assistant; has steps and a result.
- **Config export**: the nightly copy of a Site's Home Assistant configuration in the Site's private repo.
- **Reset token**: a per-Site secret that lets the Site's Home Assistant ask its Box for a Reset.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **outcome.reset-under-60min**: A Reset brings back a Home Assistant at the base state that accepts the Site's admin login within 60 minutes of being asked.
- **outcome.restore-without-us**: A person restores last night's backup from Home Assistant's own Backups page with no Fleet admin help.
- **outcome.backup-every-night**: Every provisioned Site has a backup in the store that is at most 26 hours old on at least 29 of every 30 days.
- **outcome.warned-before-full**: The fleet is warned at least once before the store refuses a backup for lack of space.
- **outcome.mistaken-reset-undone**: A Reset pressed by mistake on a working Home Assistant can be undone by restoring its pre-Reset backup.

## Assumptions

- The thresholds are defaults chosen here: alert at 80% of the store, stale after 36 hours, wait 15 minutes for a pre-Reset backup.
- All Boxes share one login to the store; Viktor accepted that a Box could reach other Sites' backups. Each Site's backups are encrypted with its own key, so another Site cannot read them.
- Integration credentials that a client typed into Home Assistant land in the Site's private repo with the config export; Viktor accepted this.
- The config export is for history and diffs. No restore from git is built; restores go through Site backups.
- Boxes provisioned before this feature keep their mark, so a Fleet admin sets their backups up by hand or Resets them, following the rule that nothing touches a provisioned Home Assistant.
- Out of scope: a quota per Site, restoring from git, Home Assistant OS and Core upgrades.
