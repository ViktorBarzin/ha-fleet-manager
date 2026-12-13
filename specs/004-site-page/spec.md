# Feature Specification: A simple Site page

**Feature Branch**: `004-site-page`

**Created**: 2026-12-13

**Status**: Implemented (2026-12-13)

**Input**: User description: "Regarding the Site page, let's simplify a bit. Right now it's a laundry list with a lot of things on the page, and scrolling is way too long. Run a council to evaluate the usability out of 10, and iterate on the feedback until we reach at least 9 out of 10 across information density, layout and general usability. The site will mostly be used by Emo, who is not very technical, so it needs to be very simple, with few knobs and only the necessary buttons."

## User Scenarios & Testing *(mandatory)*

### User Story 1 - See at a glance whether a Site is fine (Priority: P1)

Emo opens a Site. The top of the page says whether the Box is fine, in one line, with its address and the two buttons used every day: Show logins and Apply config now. Nothing else needs a scroll on a healthy Site.

**Why this priority**: This is most visits. The old page put 13 cards of equal weight in one column, 4,151 to 5,822 px tall.

**Independent Test**: Open a Live Site with nothing blocked on a 1280 x 900 screen and see the whole Overview without a scroll.

**Acceptance Scenarios**:

1. **Given** an enrolled Site, **When** Emo opens its page, **Then** the header shows the Site name, its address as a link, the Stage badge and sentence, when the Box was last seen and its Home Assistant version, and only the buttons Show logins and Apply config now.
2. **Given** a Live Site with nothing blocked and no Reset or Lock, **When** Emo opens its page, **Then** Overview says "Nothing needs attention." above the 5 newest events.
3. **Given** a Site page, **When** Emo presses Show logins, **Then** the logins open in the header and the button becomes Hide logins, which closes them.
4. **Given** a Site page, **When** Emo presses Apply config now, **Then** the page says when the Box applies it (within a few minutes, or once it is back online) and links to History, and the button stays disabled for 2 minutes.

---

### User Story 2 - What needs attention comes first (Priority: P1)

When something is wrong, it shows above everything else: a running Reset, a Locked Box with its Recovery key, a Box still installing, a blocked device.

**Why this priority**: Home Assistant is down while a Reset runs, and a Locked Box waits for a person at it. Hiding either on a back tab is worse than the old long page.

**Independent Test**: Queue a Reset and see it above the tabs on Overview; block a device and see it on Overview.

**Acceptance Scenarios**:

1. **Given** a Reset that is queued, runs, or ended without a sign that Home Assistant works, **When** Emo opens the Site, **Then** the header says so in place of the Stage, and the Reset and its steps show above the tabs on every tab.
2. **Given** a Locked Box, **When** Emo opens the Site, **Then** the Locked notice and the Recovery key show above the tabs.
3. **Given** a Site that is not Live yet, **When** Emo opens Overview, **Then** it shows the install steps; once the Site is Live they are gone.
4. **Given** a device the Box blocks, **When** Emo opens Overview, **Then** it lists the device with Never block; with none blocked, Overview shows no Blocked devices card.

---

### User Story 3 - Everything else is one tab away, folded (Priority: P2)

The rest of the page sits on two more tabs. Activity holds every event, this Site's Requests and the install log. Settings holds the photo, the address, the Box's facts and one closed "Rarely needed" section with the Recovery key, the tunnel Rotation, Reset, Rename and Remove. Each form opens only when Emo presses its button.

**Why this priority**: These are used rarely, and some can take Home Assistant down.

**Independent Test**: Open Settings and see one button for each of Change address, Rename and Remove, and no form until one is pressed.

**Acceptance Scenarios**:

1. **Given** a Site page, **When** Emo picks a tab, **Then** the address holds the tab (`?tab=activity`, `?tab=settings`), and a reload or a shared link opens the same tab.
2. **Given** the Activity tab, **When** it opens, **Then** it shows the 15 newest events with a button for the older ones, the 10 newest Requests, and a closed Install log.
3. **Given** the Settings tab, **When** it opens, **Then** "Rarely needed" is one closed line; opened, Rename and Remove each show as one button, as Change address does, and their forms open only on a press.
4. **Given** an online Box, **When** Emo opens Settings, **Then** Remove is disabled and says to power the Box off first.

---

### Edge Cases

- A planned Site, or one the fleet does not list: the page keeps its own layout, with no tabs.
- A fresh sign-in for Show logins or Show Recovery key comes back to the same tab.
- A rename in progress or stopped: its notice shows above the tabs; the Rename card hides while a rename is unfinished.
- The Never blocked list is empty: Settings shows no card for it, since the list only fills from Never block on a blocked device.

## Requirements *(mandatory)*

### Functional Requirements

- **page.header**: An enrolled Site's page MUST start with a header holding the Site name, its address as a link, the Stage badge and sentence, the last-seen time, the Home Assistant version, the Box warnings and a status read error, and only two buttons: Show logins and Apply config now.
- **page.logins-toggle**: Show logins MUST open the logins inside the header and turn into Hide logins, which closes them. The open logins MUST say that each view is recorded.
- **page.apply-note**: After Apply config now, the page MUST say when the Box applies the config: within a few minutes when it is online, once it is back online when it is not. It MUST link to History, where the Request's output shows, and keep the button disabled for 2 minutes.
- **page.tabs**: Under the header, the page MUST offer the tabs Overview, Activity and Settings, and keep the chosen tab in the address.
- **page.reset-above-tabs**: A Reset that is queued, runs or failed to provision MUST show above the tabs, with its steps, and so MUST a Reset that gave no result until a good apply comes after its last step. The header MUST then say so in place of the Stage: "Reset queued", "Resetting", "Reset gave no result" or "Reset failed", and add "The Box is offline." when it is. A failed Reset leaves on its own: the Box retries provisioning on every run until it logs `provisioned`. A Reset that never started touched nothing and stays in Settings.
- **page.locked-above-tabs**: A Locked Box's notice and its Recovery key MUST show above the tabs.
- **page.progress-until-live**: Overview MUST show the install steps while the Site is not Live, or while its Stage has a failure log, and not otherwise.
- **page.blocked-when-any**: Overview MUST show the Blocked devices card only while the Box blocks a device.
- **page.recent-activity**: Overview MUST show the 5 newest events and a link to the rest; when the Stage is fine (Live, online, last apply good), with no Reset above the tabs, no Lock, no Box warning, no status read error and nothing blocked, it MUST say "Nothing needs attention."
- **page.activity-tab**: Activity MUST show the 15 newest events with a button that shows the older ones, the 10 newest Requests of the Site, and the boot server's events in a closed Install log.
- **page.settings-tab**: Settings MUST hold the Site photo, the address card, the Box's Service tag, last apply and Release, the Never blocked list when it is not empty, and one closed "Rarely needed" section with the Recovery key, the tunnel Rotation, Reset, Rename and Remove.
- **page.rare-actions-folded**: Change address, Rename and Remove MUST each show as one button until pressed. Remove MUST be disabled while the Box is online.

### Key Entities

- **Site page**: the page of one Site at `/sites/<slug>`, with its tab in `?tab=`.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **outcome.overview-one-screen**: The Overview of a Live Site with nothing blocked fits a 1280 x 900 screen without a scroll; the old page was 4,151 px tall.
- **outcome.council-nine**: Three independent reviewers score the page at least 9 out of 10 on information density, layout and general usability, for a Fleet admin who is not technical. Met in round 5: 9/9/9 from all three (round 0, the old page: 3/3/4).

## Assumptions

- The words on the page follow the fleet glossary. "Recent events" and "Events" name the Box's history, so they do not clash with the top bar's History page, which lists Requests.
- The top bar that every page shares is out of scope.
