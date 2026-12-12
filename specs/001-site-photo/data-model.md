# Data model: Site photo

## `site_photos` (new, migration `0011_site_photos.sql`)

| column | type | rule |
|---|---|---|
| `slug` | text, primary key | matches `SLUG_RE`; no foreign key, so the row outlives a removed Site and serves a Planned Site (`photo.kept-on-remove`, `photo.one-per-site`) |
| `photo` | bytea, not null | JPEG, PNG or WebP by bytes, at most 2 MB (`photo.accepts-images-only`) |
| `photo_type` | text, not null | the sniffed type: `image/jpeg`, `image/png` or `image/webp` |
| `thumb` | bytea, not null | same type rule, at most 100 KB |
| `thumb_type` | text, not null | the sniffed type |
| `updated_by` | text, not null | the Fleet admin's username |
| `updated_at` | timestamptz, not null | set on every save; the version in the image URL |

Writes: the web app only. PUT is an upsert on `slug` (`photo.replace`); DELETE removes the row (`photo.delete`). Last write wins.

## Read shapes

- `photoVersions(db): Record<slug, number>`: `updated_at` in ms for every row, with no bytes. `getFleet` returns it as `photos`.
- `getSitePage` returns `photo: number | null` for its slug.
- `getPhoto(db, slug, size)`: the bytes and type of `photo` or `thumb`, or null.
