# Feature Specification: Rename a Site

**Feature Branch**: `003-site-rename`

**Created**: 2026-12-12

**Status**: Implemented (2026-12-13)

**Input**: User description: "Let's add the ability to rename the host in our admin UI, then rename the first Site." Decided with Viktor on 2026-12-12: the whole Site identity changes, the Site's config repo is renamed with its contents kept, Home Assistant is not touched, the address may be down for 1 to 2 minutes, and the stored history moves to the new slug.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Rename a Site from its page (Priority: P1)

A Fleet admin opens a Site's page and chooses Rename. They type the new slug, type the current slug to confirm, and queue the Request. The fleet renames the Site end to end: the Box's own names, its tailnet name, its public address, its config repo, its secrets and the boot server's entry. Home Assistant on the Box keeps running with its configuration, users and logins as they were. After a minute or two the Site answers at its new address, and the fleet manager shows it under the new slug with its full history.

**Why this priority**: This is the feature. A Site enrolled under a temporary code gets the name the Fleet admins use for it.

**Independent Test**: On the simulated Box, rename a Site from `site-a` to `site-b` in the fleet manager. Then check that `https://<prefix>site-b.<domain>` answers, the old address does not, the Box applies config from the renamed repo, the Site's admin login still signs in to Home Assistant, and the Site page lists the events from before the rename.

**Acceptance Scenarios**:

1. **Given** a Site page, **When** a Fleet admin chooses Rename, **Then** the page asks for the new slug and for the current slug typed again, and queues the Request only when the typed slug matches.
2. **Given** a queued rename of an online Box, **When** the worker runs it, **Then** the Site is listed under the new slug and no part of the fleet holds the old slug any more.
3. **Given** a finished rename, **When** someone opens the new address, **Then** Home Assistant answers with the configuration, users and logins it had before.
4. **Given** a finished rename, **When** someone opens the old address, **Then** it no longer reaches the Box.
5. **Given** a finished rename, **When** the Box next applies config, **Then** it fetches the Site config from the renamed repo and the Run succeeds.
6. **Given** a finished rename, **When** a Fleet admin opens the new Site page, **Then** it shows the Box status, the Box events, the Requests and the photo from before the rename, and the rename itself as a Request.
7. **Given** a finished rename, **When** a Fleet admin runs a status check, apply config or a tunnel rotation on the Site, **Then** it works under the new slug.

---

### User Story 2 - A rename that cannot finish leaves the Site working (Priority: P1)

A rename stops partway: a network failure, a slow DNS answer, or the worker restarting. The Site still works: the Box stays on the tailnet and keeps fetching its Site config. The Request shows as failed with the step that stopped. A Fleet admin queues the same rename again, and it continues from where it stopped.

**Why this priority**: A rename touches seven systems. A Box that loses its config fetch or its tailnet connection needs someone to go on site. This story keeps a failure recoverable from the fleet manager.

**Independent Test**: On the simulated Box, start a rename and stop the worker after the Box has been renamed and before the address has moved. Check the Box still applies config and answers on the tailnet. Queue the rename again and check it finishes as in Story 1.

**Acceptance Scenarios**:

1. **Given** a Box that is offline or cannot be reached, **When** the rename runs, **Then** the Request fails before anything changes, and the message says the Box could not be reached.
2. **Given** a rename that failed after some steps, **When** a Fleet admin looks at the Request, **Then** it says which step failed and that queueing the same rename again finishes it.
3. **Given** a rename that failed after some steps, **When** a Fleet admin presses "Finish rename" on the Site page, under either slug, **Then** the same rename is queued, skips the finished steps and completes the rest.
4. **Given** a rename that failed at any step, **When** the Box next applies config, **Then** it fetches its Site config.
5. **Given** a rename that failed at any step, **When** a Fleet admin checks the Box's status, **Then** the Box answers on the tailnet.

---

### User Story 3 - Wrong names are refused before anything changes (Priority: P2)

A Fleet admin types a slug that breaks the slug rules, is already used by another Site or a planned Site, or equals the current slug. The fleet manager refuses it on the page, and the worker refuses it again if such a Request reaches it.

**Why this priority**: Two Sites under one slug would share secrets and an address. The check is cheap and stops the costly failure.

**Independent Test**: Try to rename a Site to an existing Site's slug, to a planned Site's slug and to `Bad_Name`, and check each is refused with a message and no Request runs.

**Acceptance Scenarios**:

1. **Given** a rename to a slug that breaks the slug rules, **When** the admin queues it, **Then** the page refuses it and names the rule.
2. **Given** a rename to the slug of another Site or a planned Site, **When** the admin queues it, **Then** the page refuses it and says the slug is in use.
3. **Given** a rename to the Site's current slug, **When** the admin queues it, **Then** the page refuses it.
4. **Given** another domain change or rename is queued or running, **When** the admin queues a rename, **Then** the page refuses it and says which change is in progress.
5. **Given** a rename that stopped while its mark is set, **When** any other change tries to apply Site settings, **Then** it is refused, and the message names the rename and how to finish it.

---

### Edge Cases

- A rename is queued while an apply config, a status poll or a tunnel rotation for the same Site is running: the rename runs after it, because the worker runs one Request at a time.
- The Site has more than one tunnel, from an unfinished domain move: the rename is refused until the move is finished, and the message says so.
- The Box's Home Assistant is down: the rename goes ahead, because it does not touch Home Assistant. The new address then answers with whatever the old one answered.
- The Box fetches its Site config while the repo is being renamed: the fetch reaches the repo under either the old or the new address, so it does not fail.
- A status poll runs between steps of a failed rename: it must not delete the stored history of either slug.
- Someone opens the old Site page after the rename: the page says the Site was renamed and links to the new slug.

## Requirements *(mandatory)*

### Functional Requirements

- **rename.request**: A Fleet admin MUST be able to queue a rename from a Site's page, giving the new slug and typing the current slug to confirm.
- **rename.slug-rules**: The new slug MUST follow the same rules as the slug of a new Site, and the fleet manager and the worker MUST each refuse one that does not.
- **rename.slug-free**: The new slug MUST NOT be the slug of another Site or of a planned Site, and MUST differ from the current slug.
- **rename.one-at-a-time**: A rename MUST be refused while another domain change or rename is queued or running in the fleet, and a domain change MUST be refused while a rename is queued or running.
- **rename.mark-blocks-applies**: From the moment a rename marks the Site until the site list holds the new slug, every other apply of Site settings MUST be refused, by the CLI and the infra pipeline alike, with a message that names the rename and the command that finishes it. The fleet manager refuses other Site changes only while a rename is queued or running; a rename that stopped later reaches the admin as a failed Request and a "Finish rename" button.
- **rename.single-tunnel**: A rename MUST be refused while the Site has an unfinished domain move.
- **rename.box-first**: A rename MUST first check that the Box can be reached, and a Box that cannot be reached MUST stop the rename with no change made.
- **rename.box-names**: The Box's own host name, its tailnet name and the slug and Site config repo address it keeps MUST change to the new slug.
- **rename.repo**: The Site's config repo MUST be renamed to the new slug and keep its contents, its history and the Box's access to it.
- **rename.address**: The Site's public address MUST change from `<prefix><old>.<domain>` to `<prefix><new>.<domain>` in the same domain, and the old address MUST stop reaching the Box.
- **rename.downtime**: The Site's public address MUST be back within 3 minutes of going down during a rename; a rename that waits longer fails with a message that it can be finished.
- **rename.secrets**: The Site's secrets, its Recovery key and its logins MUST move to the new slug with the same values. The old copies MUST be removed only after the new ones read back.
- **rename.ha-untouched**: A rename MUST NOT change Home Assistant on the Box: its configuration, its users and the Site's admin and Installer logins stay as they were.
- **rename.boot-entry**: The boot server's entry for the Box MUST take the new slug without changing its state, so the Box is not set up for a reinstall.
- **rename.history**: Every stored row of the Site under the old slug MUST move to the new slug: in the fleet manager, the Box status, Box events, Requests, reveals, planned data and the photo; on the boot server, the events.
- **rename.history-kept**: No status poll during or after a rename MUST delete the stored history of the Site under either slug.
- **rename.resume**: A rename that failed MUST finish when a Fleet admin queues it again with "Finish rename" from the Site page, under either slug, skipping the steps already done.
- **rename.pair-checked**: Resuming MUST be refused unless the fleet's own record shows the Site was being renamed from that old slug to that new slug.
- **rename.recoverable**: After a rename stops at any step, the Box MUST still be on the tailnet and still fetch its Site config.
- **rename.reports-step**: A failed rename MUST say which step failed and that the same rename can be queued again.
- **rename.old-page**: The page of the old slug MUST say the Site was renamed and link to the new slug.
- **rename.recorded**: The rename MUST be kept as a Request in the Site's history, with who asked for it and both slugs.

### Key Entities *(include if feature involves data)*

- **Site**: one client location with one Box, known by its slug. A rename changes the slug and keeps everything else about the Site.
- **Rename Request**: a Request of kind `rename` that holds the current slug and the new slug, and records who asked, the state and the output.
- **Box**: the machine at the Site. It keeps its own copy of the slug and of its Site config repo address, which the rename changes.
- **Site config repo**: the private repo per Site that holds the Site's settings and its Home Assistant configuration export.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **outcome.rename-under-10min**: A rename of an online Box finishes in under 10 minutes from the moment the worker takes it.
- **outcome.address-back-3min**: The Site's public address is down for at most 3 minutes during a rename.
- **outcome.no-site-visit**: No rename, finished or failed, needs anyone at the Site to bring the Box back.
- **outcome.ha-same**: After a rename, the Site's admin login signs in to Home Assistant on the first try, and the Home Assistant configuration is the same as before.
- **outcome.no-old-slug**: After a rename, no fleet list, secret path, repo, tunnel, tailnet name, boot server entry or stored row names the old slug.

## Assumptions

- The rename keeps the Site in its current domain and with its current host prefix. A domain move stays a separate Request.
- The note that a slug is a neutral code is advice, and no check enforces it: a rename may use a name the Fleet admins use for the Site. The slug pattern is still checked.
- The Box runs a Release that supports the rename before the first rename; that Release ships before the fleet manager offers Rename.
- Password manager items that name the old address, and Slack messages sent before the rename, are out of scope and keep the old slug.
- The Box's Home Assistant is out of scope: the rename does not change its configuration, its external address setting or its users.
- The tailnet name of the Box follows the pattern `fleet-<slug>`, as for a new Box.
