# Research: Site photo

## Where the bytes live

- **Decision**: Postgres `bytea` in `site_photos`.
- **Rationale**: the infra `tanstack_app` module has no Bucket, and the fleet has tens of Sites, so under 20 MB in total. No infra change, and the nightly database backup covers the photos.
- **Alternatives considered**: a Garage bucket (needs bucket support in the module and new secrets); Vault or the private site repo (puts pictures next to secrets and config, and only the worker writes those).

## Shrinking in the browser

- **Decision**: `createImageBitmap(file, { imageOrientation: "from-image" })`, draw onto a canvas at most 1600 px on the long side, `toBlob("image/jpeg", 0.85)`; the same for a 160 px thumbnail at quality 0.8.
- **Rationale**: every current browser has both calls, so no library is needed. `from-image` applies the EXIF rotation of phone photos. Drawing to a canvas drops EXIF, so GPS tags never reach the server. Safari hands the page a JPEG for an iPhone HEIC photo picked through `accept="image/*"`.
- **Alternatives considered**: shrinking on the server (needs an image library in the Bun image, and the full camera file crosses the network first).

## How the browser sends and reads it

- **Decision**: one server route, `/api/sites/<slug>/photo`: `GET` (with `?size=thumb` for the thumbnail), `PUT` with multipart form fields `photo` and `thumb`, `DELETE`. The page and the Fleet list put `?v=<updatedAt ms>` in each `<img>` URL; the GET answers `Cache-Control: private, max-age=31536000, immutable`.
- **Rationale**: an `<img>` needs a URL, which a server function cannot give. Keeping all three methods on one route puts the photo rules in one place. The version in the URL lets the browser cache a photo for good and fetch a new one when it changes.
- **Alternatives considered**: a server function for the upload (it would still need the GET route, so two places hold one rule); data URLs inside `getFleet` (every refetch would resend every thumbnail).

## Type check by bytes

- **Decision**: `sniffImageType(bytes)`: JPEG `FF D8 FF`, PNG `89 50 4E 47 0D 0A 1A 0A`, WebP `RIFF....WEBP`; anything else is refused with 415. The GET answers with the stored type and `X-Content-Type-Options: nosniff`.
- **Rationale**: a declared type or file name can lie; the stored bytes are served back to admins, so they must be a picture.

## Live update

- **Decision**: the PUT and DELETE publish `invalidate ["sites"]` to every stream (`null` topic), in the same transaction, with the caller's tab id as `source`.
- **Rationale**: `getFleet` and `getSitePage` both sit under `["sites"]` and both carry the photo versions, so one key refreshes both pages.
