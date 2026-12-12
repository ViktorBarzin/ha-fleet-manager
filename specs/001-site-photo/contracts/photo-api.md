# Contract: `/api/sites/<slug>/photo`

Every method: a signed-in Fleet admin (`requireFleetAdmin`), else 401 or 403. A slug that does not match `SLUG_RE` answers 400. PUT and DELETE pass the app's CSRF check.

## GET

| query | answer |
|---|---|
| none | 200, the photo, `Content-Type` its stored type |
| `size=thumb` | 200, the thumbnail |
| no photo | 404 |

Headers: `Cache-Control: private, max-age=31536000, immutable`, `X-Content-Type-Options: nosniff`. The page adds `?v=<updated_at ms>`; the server ignores it.

## PUT

Body: `multipart/form-data` with files `photo` and `thumb`. The tab id header (`CLIENT_ID_HEADER`) is optional.

| case | answer |
|---|---|
| saved | 200 `{ "updatedAt": <ms> }`, then `invalidate ["sites"]` to every stream |
| a field missing | 400 |
| `photo` over 2 MB or `thumb` over 100 KB | 413, with the limit in the message |
| either not JPEG, PNG or WebP by its bytes | 415 |

A refused PUT leaves the stored row as it was.

## DELETE

204, also when there was no photo; publishes `invalidate ["sites"]`.

## Not changed

`/api/installer/sites` returns no photo and no photo URL (`photo.admins-only`).
