# Implementation Plan: Site photo

**Branch**: `001-site-photo` | **Date**: 2026-12-12 | **Spec**: [spec.md](spec.md)

**Input**: Feature specification from `/specs/001-site-photo/spec.md`

## Summary

A Fleet admin adds one photo per Site slug on the Site page; the Fleet list shows a thumbnail of it. The browser shrinks the picture to a 1600 px JPEG and a 160 px JPEG thumbnail, and sends both to one `/api` route. The web app stores both in a new Postgres table, `site_photos`, and serves them back behind `requireFleetAdmin`. Each write publishes `["sites"]`, so every open Fleet list and Site page refetches. The worker does not change.

## Technical Context

**Language/Version**: TypeScript on Bun 1.4.3, TanStack Start 1.169 (pinned)

**Primary Dependencies**: Drizzle ORM, `@viktorbarzin/auth` (`handleApi`), `@viktorbarzin/realtime`, zod; browser `createImageBitmap` and `<canvas>.toBlob`

**Storage**: Postgres (shared CNPG), new table `site_photos` with `bytea` columns, migration `drizzle/0011_site_photos.sql`

**Testing**: `bun test` (unit + DB against `TEST_DATABASE_URL`), Playwright e2e against the built server

**Target Platform**: the web app pod on the infra path (`modules/kubernetes/tanstack_app`); current desktop and phone browsers

**Project Type**: web application (one TanStack Start app)

**Performance Goals**: the Fleet list loads only thumbnails (at most 100 KB each, about 10 KB in practice); the full photo loads only on its Site page

**Constraints**: photo at most 2 MB, thumbnail at most 100 KB; JPEG, PNG or WebP by magic bytes; connection budget unchanged (no new pool, no new process)

**Scale/Scope**: tens of Sites, so under 20 MB in the table

## Constitution Check

| principle | result |
|---|---|
| The web app only queues Requests | **Amended.** The web app writes `site_photos` too. A photo changes nothing on a Box and runs no CLI, so it needs no Request. The constitution, CLAUDE.md and the schema comment list the new table (Complexity Tracking). |
| A Request is parsed twice and runs with no shell | Not touched: no Request kind added. |
| Only Fleet admins get in | Pass. The route calls `requireFleetAdmin` on every method. `/api/installer/sites` does not change and returns no photo. |
| Fleet words | Pass. UI says "Photo", "Add photo", "Replace photo", "Delete photo", and "Site". |
| No client facts in the repo | Pass. Photos live only in the database; tests draw pictures on a canvas or build bytes in code. |
| Two paths to production | Pass. Web app only: a push to `master` deploys it. No worker or CLI change. |

Re-check after Phase 1: unchanged.

## Project Structure

### Documentation (this feature)

```text
specs/001-site-photo/
├── plan.md
├── research.md
├── data-model.md
├── quickstart.md
├── contracts/photo-api.md
└── checklists/requirements.md
```

### Source Code (repository root)

```text
src/
├── lib/
│   ├── photo.ts                 # sniffImageType, limits, photoUrl(slug, version, size)
│   ├── photo.test.ts
│   └── photo-resize.ts          # browser only: File -> {photo, thumb} JPEG blobs
├── server/
│   ├── db/schema.server.ts      # + sitePhotos
│   ├── photos.server.ts         # savePhoto, deletePhoto, getPhoto, photoVersions
│   ├── photos.server.test.ts
│   └── fleet.functions.ts       # getFleet and getSitePage return photo versions
├── routes/
│   ├── api/sites.$slug.photo.ts # GET, PUT, DELETE
│   ├── _fleet/index.tsx         # thumbnail column via components/fleet.tsx
│   └── _fleet/sites/$slug.tsx   # Photo card, enrolled and Planned Site
└── components/site-photo.tsx    # SitePhotoCard, SiteThumb
drizzle/0011_site_photos.sql
e2e/photo.spec.ts
```

**Structure Decision**: one app, existing layout. Pure rules in `src/lib/photo.ts` so both the page and the server use the same limits.

## Complexity Tracking

| Violation | Why Needed | Simpler Alternative Rejected Because |
|-----------|------------|-------------------------------------|
| The web app writes a fourth table, `site_photos` | A photo is app-only data; routing it through a Request and the worker adds a CLI call that does nothing on the fleet | Storing it in a Site's repo or Vault puts client pictures next to config and needs a worker build for no gain |
