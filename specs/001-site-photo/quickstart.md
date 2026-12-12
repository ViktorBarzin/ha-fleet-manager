# Quickstart: prove Site photo works

## Prerequisites

A throwaway Postgres and the test browser (README, "Run locally"). Use `/usr/local/bin/bun`.

## Automated

```sh
bun run check && bun run build && bun run typecheck
TEST_DATABASE_URL=<admin url> bun run test      # photo.test.ts, photos.server.test.ts
TEST_DATABASE_URL=<admin url> bun run test:e2e  # e2e/photo.spec.ts
```

Each test names the spec ID it covers. No test is skipped.

## By hand

1. `DATABASE_URL=... DEV_USER=admin PORT=<port> bun run dev`.
2. Open a Site page, Add photo, pick a large camera photo. Expect the photo on the page, under 2 MB on the wire (devtools).
3. Open the Fleet list in a second tab. Expect the thumbnail in that row and same-size blanks in the others.
4. Replace and then delete the photo in the first tab. Expect the second tab to follow without a reload.
5. `curl` the GET without a session. Expect 401.
6. PUT a text file renamed `.jpg`. Expect 415 and the old photo kept.

## Live

After deploy, on `https://ha-fleet.viktorbarzin.me`: repeat steps 2 to 4 on a Planned Site, and once from a real iPhone with the camera (`homelab ios shot`).
