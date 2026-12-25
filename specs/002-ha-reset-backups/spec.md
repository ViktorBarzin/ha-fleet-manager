# Feature Specification: Home Assistant reset, golden base and backups

**Feature Branch**: `002-ha-reset-backups`

**Created**: 2026-12-12

**Status**: Draft

**Changed**: 2026-12-24, off-site copies and alerts that reach a person (User Stories 6 and 7), after the Site's backups were refused for three nights and no one heard.

**Input**: User description: "If Home Assistant is not working or is marked for reinstall, we can completely wipe it. We configure a base Home Assistant image that we ship to users. Users make configurations and do whatever they want, and if they mess up, they can always go back to the original version by resetting. Then, from the backups, we can revive a specific version. Configuration is backed up to our repository; data backups for metrics and such go to our server, 10 GB for all Sites to start, with an alert when we get close."

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Weekly backups off the Box, restored from Home Assistant (Priority: P1)

Every Sunday at 02:00 Site time each Box's Home Assistant makes a full backup and sends it to the fleet's backup store on our server. The store keeps the last 4 weeks for each Site (Viktor, 2026-12-13: weekly, Sunday, keep 4). When someone breaks their setup, they open Home Assistant's own Backups page, pick a week, and restore it, with no Fleet admin involved.

**Why this priority**: Nothing backs Home Assistant up today. Each later story needs backups that live off the Box, because a Reset wipes everything on it.

**Independent Test**: Provision a Box and wait for the Sunday backup, or start one with the automatic settings. Change a setting in Home Assistant, then restore that backup from its Backups page and see the setting come back.

**Acceptance Scenarios**:

1. **Given** a provisioned Box, **When** Sunday 02:00 Site time passes, **Then** the backup store holds a new full backup for that Site, encrypted with that Site's key.
2. **Given** a Site with 4 weekly backups in the store, **When** the next one is made, **Then** the oldest weekly backup of that Site is deleted and the 4 newest stay.
3. **Given** a provisioned Box, **When** someone opens Home Assistant's Backups page, **Then** it lists that Site's backups in the store and no other Site's.
4. **Given** a backup in the store, **When** someone restores it from Home Assistant's Backups page, **Then** Home Assistant comes back as it was when the backup was made.
5. **Given** the store is past 80% of its 10 GiB, **When** the next check runs, **Then** an alert fires that names how full the store is.
6. **Given** a provisioned Site whose newest backup is more than 8 days old, **When** the next check runs, **Then** an alert fires that names the Site.

---

### User Story 2 - Reset a Box from the fleet manager (Priority: P1)

A Fleet admin opens a Site's page and presses Reset, because Home Assistant is broken or the client asked to start over. The Box first tries to back up Home Assistant to the store, then wipes Home Assistant completely and provisions it again from the base. The Site's logins and address stay the same.

**Why this priority**: This is the way back from a Home Assistant too broken to load. It works without Home Assistant answering.

**Independent Test**: On a test Box, change a setting, press Reset in the fleet manager, wait for it to finish, and sign in with the Site's admin login to a Home Assistant at the base state. Then restore the pre-Reset backup from Home Assistant's Backups page.

**Acceptance Scenarios**:

1. **Given** a Site page, **When** a Fleet admin presses Reset, **Then** the page asks them to type the Site's slug before it queues the Reset.
2. **Given** a queued Reset and a working Home Assistant, **When** the Box runs it, **Then** a full backup goes to the store before anything is wiped.
3. **Given** a queued Reset and a Home Assistant that cannot make a backup, **When** the Box runs it, **Then** the Reset goes ahead, and the fleet manager says no pre-Reset backup was made and why.
4. **Given** a Reset in progress, **When** it finishes, **Then** Home Assistant is at the base state with the Site's own admin and Installer logins, and its weekly backups are set up again.
5. **Given** a Reset in progress, **When** a second Reset is asked for the same Box, **Then** the second one is refused and the page says a Reset is already running.
6. **Given** a Box that is offline, **When** a Fleet admin presses Reset, **Then** the Request stays queued and runs when the Box is online again, and a Fleet admin can cancel it while it waits.

---

### User Story 3 - Golden base (Priority: P2)

A Fleet admin sets up one Home Assistant by hand in its UI the way every new client should get it: dashboards, integrations, defaults. They save it as a backup and save that on the devvm as the golden backup. Every Box provisioned afterwards, new or Reset, starts from that golden backup, then gets its own Site's logins and settings.

**Why this priority**: Without a golden backup, a Reset goes back to a bare Home Assistant, which is still useful. The golden backup makes "go back to the original version" mean the setup we ship.

**Independent Test**: Save a golden backup that has one dashboard, Reset a test Box, and see that dashboard on the Box with the Site's own logins.

**Acceptance Scenarios**:

1. **Given** a backup file, its key and its owner login, **When** a Fleet admin saves it on the devvm, **Then** it becomes the current golden backup, and the fleet manager's base page shows when it was made and who saved it.
2. **Given** a current golden backup, **When** a Box is provisioned, **Then** its Home Assistant starts from the golden backup.
3. **Given** a Box provisioned from the golden backup, **When** anyone tries to sign in with a login, a session or a token that existed in the golden Home Assistant, **Then** it fails.
4. **Given** no golden backup saved, **When** a Box is provisioned, **Then** it is provisioned as today, from a fresh Home Assistant.
5. **Given** a new golden backup, **When** it is saved, **Then** Boxes already provisioned do not change.
6. **Given** a golden backup that a Box's Home Assistant cannot restore, **When** the Box is provisioned, **Then** the Box is provisioned from a fresh Home Assistant instead, and the Box page shows why the golden backup was not used.

---

### User Story 4 - Reset from inside Home Assistant (Priority: P3)

A client's Home Assistant admin who has made a mess presses Reset in Home Assistant, confirms, and gets the base back without calling us.

**Why this priority**: Self-service for clients. The fleet manager Reset already covers every case, including a broken Home Assistant.

**Independent Test**: As a Home Assistant admin on a test Box, press Reset in Home Assistant and confirm. The Box backs up, wipes and provisions as in User Story 2. As the Installer login, see no Reset button.

**Acceptance Scenarios**:

1. **Given** a provisioned Box, **When** a Home Assistant admin opens Home Assistant, **Then** a Reset button is there.
2. **Given** the Installer login or another non-admin user, **When** they open Home Assistant, **Then** no Reset button is shown to them. Home Assistant has no per-user permission on actions, so such a user can still start a Reset through its API; Viktor accepted this.
3. **Given** a Home Assistant admin presses Reset, **When** they confirm, **Then** the Box does the same Reset as User Story 2.
4. **Given** a request to the Box's reset service without the Site's reset token, **When** it arrives, **Then** the Box refuses it and wipes nothing.

---

### User Story 5 - Config history in the Site's repo (Priority: P3)

Every night the Box copies Home Assistant's configuration into the Site's private git repo, so Fleet admins can see what changed and when.

**Why this priority**: It answers "what did they change before it broke". Restores still go through the backups of User Story 1.

**Independent Test**: Change an automation in Home Assistant, wait a night, and see a commit in the Site's repo with that change.

**Acceptance Scenarios**:

1. **Given** a provisioned Box whose configuration changed since the last export, **When** the night passes, **Then** the Site's repo has one new commit with the changes.
2. **Given** no change since the last export, **When** the night passes, **Then** the Site's repo still has one new commit, which records only when the export ran.
3. **Given** an export, **When** a Fleet admin reads the repo, **Then** it holds the configuration files and Home Assistant's UI-made configuration, and no database, logs, backups or Home Assistant login tokens.
4. **Given** an export that fails, **When** a Fleet admin opens the Box page, **Then** its history shows the failure and why.

---

### User Story 6 - Every config also lives outside our infra (Priority: P2)

Each fleet repo has a private copy on GitHub that follows every commit, so the Site's config history, the playbook and the boot server's code survive a loss of Forgejo or of the whole homelab.

**Why this priority**: Every copy of the fleet's config was inside the homelab. Full backups stay there, since they are too large for git.

**Independent Test**: Add a Site, then see a private GitHub repo with the same name that holds the Site repo's commits, and see the next night's export arrive on GitHub.

**Acceptance Scenarios**:

1. **Given** a Site being added, **When** the add completes, **Then** a private GitHub repo with the Site repo's name exists and receives every new commit of the Site repo.
2. **Given** GitHub refuses or does not answer while a Site is added, **When** the add completes, **Then** the Site is added, the Request shows that the mirror is missing, and `homelab fleet mirror <slug>` later makes it.
3. **Given** the fleet's repos as they are today, **When** a Fleet admin runs `homelab fleet mirror --all`, **Then** the playbook repo, the boot server repo and every Site repo have a private GitHub copy, and a second run changes nothing.
4. **Given** a renamed Site, **When** the rename completes, **Then** its GitHub copy carries the new name and keeps receiving commits.
5. **Given** a removed Site, **When** the remove completes, **Then** its GitHub copy is archived and kept.

---

### User Story 7 - A backup problem reaches a person (Priority: P1)

When a Site's backup, config export or mirror stops working, a Fleet admin hears of it on Slack, the same day for a refused upload and within two days for the rest.

**Why this priority**: From 22 to 24 December 2026 the store refused every backup upload of a Site. The stale-backup alert fired on 21 December, but no one received it, so the Site had no backup for 11 days.

**Independent Test**: Make the store refuse one upload from a test Box and see a Slack message within an hour; stop a test Box's export for two nights and see a message that names the Site.

**Acceptance Scenarios**:

1. **Given** the store refuses a backup upload, **When** an hour passes, **Then** Viktor has a Slack message that says a backup upload was refused and how to find the Site.
2. **Given** a Site whose newest config commit is more than 48 hours old, **When** the alert is evaluated, **Then** Viktor has a Slack message that names the Site.
3. **Given** a fleet repo with no GitHub copy, or whose last push to GitHub failed, for 24 hours, **When** the alert is evaluated, **Then** Viktor has a Slack message that names the repo.
4. **Given** any HA fleet alert fires, **When** it fires, **Then** it reaches Viktor on Slack.

---

### Edge Cases

- Power is lost in the middle of a Reset, after Home Assistant's disk is deleted: the next Run makes a new disk and provisions it.
- The store is full: the weekly backup fails, Home Assistant reports it on its own Backups page, and the store alert has already fired at 80%.
- A Reset is asked for during the weekly backup: the pre-Reset backup waits for it or fails, and the Reset goes ahead.
- The golden backup was made on a newer Home Assistant than a Box downloads: User Story 3, scenario 6.
- A Reset or a new golden backup changes Home Assistant's instance, and Home Assistant's own retention counts only backups of the current instance: the fleet deletes the older ones by the same rules (`backup.keeps-four`).
- Someone restores a backup made before a Reset: Home Assistant comes back with that backup's settings and logins, which are the Site's own.
- A Box provisioned before this feature, such as ha1, is never provisioned again while its mark exists, so nobody sets its backups up automatically. A Fleet admin sets them up by hand in its Home Assistant from the values the fleet manager shows, or Resets the Box.
- A Site's `configuration.yaml` loads packages some other way than the fleet expects, or the Reset script does not load: provisioning leaves the Reset button out, records why in its steps and completes. The fleet manager Reset still works.
- A person removes the Reset button or the backup location from their Home Assistant: it stays removed. The fleet manager Reset still works, and the stale-backup alert fires.
- The fleet's GitHub token is revoked or GitHub is down: Forgejo keeps every commit, the mirror alert fires after 24 hours, and pushes resume once the token works again, carrying the commits made meanwhile.
- A Box is off for days: its export stops and the export alert names the Site; the offline Slack message has already said why.
- A security filter in front of the store refuses uploads but lets small requests through: Home Assistant shows "Access denied", and the refused-upload alert fires within the hour.

## Requirements *(mandatory)*

### Functional Requirements

- **backup.weekly-full**: A provisioned Box's Home Assistant MUST make a full backup every Sunday at 02:00 Site time and send it to the fleet backup store. Full means the config, the database, every add-on and the share, ssl and local add-on folders; media is left out for size.
- **backup.keeps-four**: The store MUST keep the 4 newest weekly backups of each Site and delete older weekly backups of that Site, whichever Home Assistant instance made them. Backups a person makes by hand are not deleted by this rule.
- **backup.pre-reset-30d**: The store MUST keep a pre-Reset backup for 30 days, then delete it.
- **backup.encrypted-per-site**: Every backup in the store MUST be encrypted with its Site's own key, kept in Vault.
- **backup.own-folder**: Each Site's backups MUST live in its own place in the store, and Home Assistant's Backups page on a Box MUST list only that Site's backups.
- **backup.folder-survives-rename**: A renamed Site MUST keep its place and its login in the store, and the fleet manager MUST show its backups under its new slug.
- **backup.own-login**: Each Site MUST reach the store with its own login, which reaches only that Site's backups. Adding a Site MUST need no step in the store, and replacing one Site's login MUST leave the others working.
- **backup.restore-in-ha**: A person MUST be able to restore any of their Site's backups in the store from Home Assistant's own Backups page.
- **backup.quota**: The store MUST hold at most 10 GiB for all Sites together; a write past that MUST fail.
- **backup.alert-near-quota**: An alert MUST fire when the store passes 80% of its quota.
- **backup.alert-stale**: An alert MUST fire when a provisioned Site's newest backup in the store is more than 8 days old, or when it has none 8 days after it was provisioned.
- **backup.set-at-provisioning**: Provisioning MUST set the Site's backup location, the Sunday 02:00 schedule, retention of 4 and key in Home Assistant.
- **backup.settings-shown**: The fleet manager MUST show a Fleet admin a Site's backup settings, store address, the Site's store login and key, behind the same reveal as the Site's logins.
- **reset.fleet-manager**: A Fleet admin MUST be able to queue a Reset of a Box from its Site page after typing the Site's slug.
- **reset.no-ha-needed**: A Reset MUST complete when Home Assistant does not answer.
- **reset.backup-first**: Before it wipes, a Reset MUST try to make a full backup to the store, encrypted with the Site's key, and wait at most 15 minutes for it. It counts as made only when the store holds it. If no backup is made, the Reset MUST go ahead and record why.
- **reset.wipes-all**: A Reset MUST delete all of Home Assistant on the Box: its configuration, history, add-ons and the backups kept on the Box. Backups in the store stay.
- **reset.reprovisions**: After the wipe, the Box MUST provision Home Assistant again from the current golden backup, or from a fresh Home Assistant when none is saved, with the Site's existing logins.
- **reset.one-at-a-time**: A Box MUST run at most one Reset at a time and refuse another while one runs.
- **reset.reports**: The fleet manager MUST show a Reset's steps as they happen: pre-Reset backup made or not and why, wiped, provisioned, failed and why.
- **reset.ha-button**: Provisioning MUST add a Reset button to Home Assistant that only Home Assistant admins see, and that asks for confirmation before it resets.
- **reset.no-overlap**: A Reset MUST NOT run alongside a Run, and nothing MUST start the old Home Assistant again while a Reset wipes it.
- **reset.ha-token**: The Box MUST reset from inside Home Assistant only on a request that carries the Site's reset token, and MUST accept such requests only from the Home Assistant VM.
- **golden.save**: A Fleet admin MUST be able to save a golden backup with its key and its owner login from the devvm; the newest saved is the current golden backup. The key and the login MUST NOT appear in a command line.
- **golden.shown**: The fleet manager MUST show the current golden backup: when it was made, when it was saved and by whom.
- **golden.private**: Only the fleet's Boxes and Fleet admins MUST be able to read the golden backup.
- **golden.base-of-provisioning**: Provisioning MUST start Home Assistant from the current golden backup when one is saved.
- **golden.site-values-on-top**: After restoring the golden backup, provisioning MUST set the Site's own admin and Installer logins, country, reverse proxy and ban settings, backup settings and reset token.
- **golden.no-shared-logins**: No login, session or token that exists in the golden Home Assistant MUST keep working on a provisioned Box.
- **golden.never-open**: While provisioning restores the golden backup, the Box's Home Assistant MUST NOT be open to onboarding by anyone, and a failed restore MUST leave it provisioned from a fresh Home Assistant.
- **golden.existing-unchanged**: Uploading a golden backup MUST NOT change Boxes already provisioned.
- **config.nightly-commit**: A provisioned Box MUST export Home Assistant's configuration to the Site's private repo every night as one commit. The commit MUST record when the export ran, so a night with no other change still makes a commit.
- **config.leaves-out**: The export MUST leave out the database, logs, backups, Home Assistant's login tokens and login store, 2FA secrets, the Site's backup key, `secrets.yaml`, which holds the reset token, and the marketplace's cache of every repository it lists, which changes on its own.
- **config.redacts-secrets**: In Home Assistant's integration config (`.storage/core.config_entries`) the export MUST write a fixed placeholder in place of every password, secret, token, API key and webhook id, so neither the Site repo nor its GitHub copy holds a login, and a new token on the Box changes nothing in the repo. A file it cannot read MUST fail the export rather than be pushed as it is.
- **config.read-only**: The export MUST only read Home Assistant and MUST work while the Box is marked provisioned.
- **config.failure-shown**: A failed export MUST show in the Box's history with its reason.
- **config.alert-stale**: An alert MUST fire for a Site whose newest commit in its repo is more than 48 hours old, and MUST name the Site.
- **mirror.fleet-repos**: The playbook repo, the boot server repo and every Site repo MUST each have a copy on GitHub that receives every new commit.
- **mirror.private**: Every GitHub copy MUST be private, on Viktor's GitHub account, with the same name as its source repo.
- **mirror.on-add**: Adding a Site MUST make its repo's GitHub copy. If that fails, the Site MUST still be added and the Request MUST show that the copy is missing.
- **mirror.repair**: `homelab fleet mirror <slug>` and `homelab fleet mirror --all` MUST make any missing copy and fix a broken one, and MUST change nothing when every copy is in place.
- **mirror.on-rename**: Renaming a Site MUST rename its GitHub copy and keep it receiving commits.
- **mirror.kept-on-remove**: Removing a Site MUST archive its GitHub copy and keep it.
- **mirror.own-token**: The fleet MUST reach GitHub with its own token, used for nothing else, kept in Vault and never in a command line.
- **mirror.alert-broken**: An alert MUST fire for a fleet repo that has had no GitHub copy, or whose last push to GitHub failed, for 24 hours, and MUST name the repo.
- **backup.alert-upload-refused**: An alert MUST fire within an hour when the store refuses a Site's backup upload, and MUST say how to find the Site.
- **alert.reaches-viktor**: Every HA fleet alert MUST reach Viktor on Slack.
- **provision.site-time-zone**: Provisioning MUST set Home Assistant's time zone to the Site's time zone, so the weekly backup runs at 02:00 site time.
- **provision.no-touch-after**: While a Box is marked provisioned, no Run MUST contact Home Assistant; a Reset and the nightly export are the only actions that reach it.

### Key Entities

- **Golden backup**: one Home Assistant backup file, its key and its owner login, saved by a Fleet admin; the current one is the base of every provisioning. Keeps when it was made, when it was saved and by whom.
- **Site backup**: a full, encrypted Home Assistant backup of one Site in the backup store; weekly or pre-Reset.
- **Backup store**: the fleet's one store on our server for every Site's backups; 10 GiB for all Sites together; one login per Site.
- **Reset**: a Request to wipe a Box's Home Assistant and provision it again; asked from the fleet manager or from inside Home Assistant; has steps and a result.
- **Config export**: the nightly copy of a Site's Home Assistant configuration in the Site's private repo, one commit a night.
- **GitHub copy**: a private GitHub repo that Forgejo pushes every commit of one fleet repo to; archived, not deleted, when its Site is removed.
- **Reset token**: a per-Site secret that lets the Site's Home Assistant ask its Box for a Reset.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **outcome.reset-under-60min**: A Reset brings back a Home Assistant at the base state that accepts the Site's admin login within 60 minutes of being asked.
- **outcome.restore-without-us**: A person restores last week's backup from Home Assistant's own Backups page with no Fleet admin help.
- **outcome.backup-every-week**: Every provisioned Site has a backup in the store that is at most 8 days old on at least 29 of every 30 days.
- **outcome.warned-before-full**: The fleet is warned at least once before the store refuses a backup for lack of space.
- **outcome.config-off-site**: Every provisioned Site's config, at most 2 days old, is on GitHub on at least 29 of every 30 days.
- **outcome.refusal-heard-same-day**: A refused backup upload reaches Viktor within 1 hour.
- **outcome.mistaken-reset-undone**: A Reset pressed by mistake on a working Home Assistant can be undone by restoring its pre-Reset backup.

## Assumptions

- The thresholds are defaults chosen here: alert at 80% of the store, stale after 8 days, wait 15 minutes for a pre-Reset backup; export stale after 48 hours and mirror broken after 24 hours (Viktor, 2026-12-24).
- Each Site's store login is derived from one fleet secret and the Site, so the store keeps nothing per Site (Viktor, 2026-12-12). A quota per Site, when needed, means one store per Site.
- Any Home Assistant user can start a Reset through Home Assistant's API, because Home Assistant has no per-user permission on actions; Viktor accepted this. The fleet manager Reset needs a Fleet admin.
- The golden Home Assistant's owner has no 2FA, and the golden backup holds no logins to a person's own accounts, since every Box gets them.
- Integration credentials that a client typed into Home Assistant land in the Site's private repo with the config export; Viktor accepted this.
- The GitHub copies hold what the Site repos hold, coordinates and people's names included; Viktor accepted private GitHub repos for this on 2026-12-24. From 2026-12-25 the export writes no integration login (config.redacts-secrets): GitGuardian flagged the MQTT and backup store passwords and the companion app's tokens in the first copies, and the app's tokens change on their own, so each change raised a new alert. Logins exported before then stay in both repos' private history. A full Home Assistant backup still holds them, and the backup store login comes from Vault.
- The fleet's GitHub token has no expiry (Viktor, 2026-12-24); the mirror alert catches a revoked token.
- Full backups are not copied to GitHub: one is about 97 MB and GitHub refuses files over 100 MB. They stay in the store and the homelab's own backup copies.
- The refused-upload alert covers the whole fleet: the store's request counts carry no Site name, and the security filter's log names the Site's address.
- The config export is for history and diffs. No restore from git is built; restores go through Site backups.
- Boxes provisioned before this feature keep their mark, so a Fleet admin sets their backups up by hand or Resets them, following the rule that nothing touches a provisioned Home Assistant.
- Out of scope: a quota per Site, restoring from git, Home Assistant OS and Core upgrades.
