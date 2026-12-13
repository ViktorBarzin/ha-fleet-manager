# Implementation Plan: A simple Site page

**Branch**: `004-site-page` | **Date**: 2026-12-13 | **Spec**: [spec.md](spec.md)

**Input**: Feature specification from `/specs/004-site-page/spec.md`

## Summary

The Site page of an enrolled Site gets a header and three tabs. The header holds the name, the address, one health line and the two everyday buttons: Show logins and Apply config now. Overview shows the install progress until the Box is Live, the devices the Box blocks now, and the 5 newest events. Activity holds every event, the 10 newest Requests and the install log. Settings holds the photo, the address, the Box facts and the Never blocked list. The rare actions sit in a closed "Rarely needed" section: Recovery key, tunnel Rotation, Reset, Rename and Remove. A Locked Box and a running, stalled or failed Reset show above the tabs, so a problem never hides in a tab. The change is in the web app only: no new Request kind, server function, table or worker change.

## Technical Context

**Language/Version**: TypeScript on Bun 1.4.3, TanStack Start 1.169, React, Tailwind

**Primary Dependencies**: TanStack Router search params (`?tab=activity|settings`), TanStack Query (the existing site, history and Reset queries)

**Storage**: none new; the page reads `site_status`, `box_events`, `requests`, `site_photos`

**Testing**: `bun test src/lib/reset.test.ts` for `resetAboveTabs`; Playwright `e2e/site-page.spec.ts` plus the existing page specs, each test named by requirement ID; the usability council (`outcome.council-nine`)

**Target Platform**: the fleet manager web app, desktop and phone

**Project Type**: web app page

**Performance Goals**: the Overview of a calm Site fits in 900 px on desktop (`outcome.overview-one-screen`)

**Constraints**: the old-slug, planned-Site and no-Site branches keep their layout; a stale browser tab keeps working because no server function changes

**Scale/Scope**: one route and four components

## Constitution Check

| Principle | Check |
|---|---|
| The web app changes the fleet only through Requests | Pass: the page queues the same Requests as before. |
| Only Fleet admins get in | Pass: no new server function; the existing ones start with `requireFleetAdmin`. |
| Fleet words | Pass: Site, Box, Request, Release, Rotation; "apply config" for a Run. |
| No client facts in the repo | Pass: tests use `site-1`, `site-a`, `sim1`, `sim2`. |

## Project Structure

### Documentation (this feature)

```text
specs/004-site-page/
├── spec.md
└── plan.md
```

### Source Code

```text
src/routes/_fleet/sites/$slug.tsx   # header, tabs, Rarely needed, RESET_HEALTH
src/components/box-history.tsx      # BlockedNow, NeverBlocked, History split
src/components/reset.tsx            # useResetState, shorter text
src/components/site-rename.tsx      # Rename behind a button
src/lib/reset.ts (+ test)           # resetAboveTabs
src/lib/stages.ts                   # pointers to History
e2e/site-page.spec.ts               # new; other page specs follow the tabs
README.md                           # Site page row
```

**Structure Decision**: The route owns the layout. The history component splits into parts the tabs place. One pure function, `resetAboveTabs`, decides when a Reset leaves Settings.

## Delivery order

1. Push to `master`: the web app builds and deploys. The worker is unchanged.
2. Check the live page on the real Site and `sim2`, desktop and phone.

## Complexity Tracking

No constitution violations.
