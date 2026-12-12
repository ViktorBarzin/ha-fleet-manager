# Feature Specification: Site photo

**Feature Branch**: `001-site-photo`

**Created**: 2026-12-12

**Status**: Implemented

**Input**: User description: "Let's add the ability to attach a photo to a Site, so that it's easier to remember which one is which."

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Attach a photo to a Site (Priority: P1)

A Fleet admin opens a Site's page and adds a photo of the place: the shop front, the cabinet the Box sits in. The photo then shows on that page. On a phone the admin can take the photo with the camera; on a computer they pick a file.

**Why this priority**: Without a way to add a photo, nothing else in this feature works.

**Independent Test**: Open a Site page, add a photo, reload the page, and see the photo.

**Acceptance Scenarios**:

1. **Given** a Site with no photo, **When** a Fleet admin adds a picture on the Site page, **Then** the Site page shows that picture.
2. **Given** a Site with a photo, **When** a Fleet admin adds another picture, **Then** the new picture replaces the old one.
3. **Given** a Site with a photo, **When** a Fleet admin deletes it, **Then** the Site page shows no photo and offers to add one.
4. **Given** a Planned Site, **When** a Fleet admin adds a photo on its page, **Then** the photo shows there and stays after the Box enrolls under the same slug.
5. **Given** a picture larger than the size limit after shrinking, or a file that is not a picture, **When** a Fleet admin adds it, **Then** the page says why it was refused and the old photo, if any, stays.

---

### User Story 2 - Tell Sites apart on the Fleet list (Priority: P2)

On the Fleet list, each Site with a photo shows a small thumbnail at the start of its row, so a Fleet admin finds a Site by its look as well as its slug.

**Why this priority**: This is where the admin chooses which Site to open, so the photo helps most here.

**Independent Test**: Add a photo to one Site, open the Fleet list, and see the thumbnail in that Site's row and an empty spot in the other rows.

**Acceptance Scenarios**:

1. **Given** a Site with a photo, **When** a Fleet admin opens the Fleet list, **Then** that Site's row starts with a thumbnail of the photo.
2. **Given** a Site with no photo, **When** a Fleet admin opens the Fleet list, **Then** that Site's row shows an empty placeholder of the same size, so the columns stay aligned.
3. **Given** two tabs on the Fleet list, **When** a Fleet admin adds or deletes a photo in a third tab, **Then** both tabs show the change without a reload.

---

### Edge Cases

- A Site is removed: its photo stays. If a Site with the same slug is enrolled or planned later, it shows that photo until someone replaces or deletes it.
- The picture is a large camera photo (for example 12 MP, 5 MB): the browser shrinks it before it is sent, so it fits the limit.
- The browser cannot read the picture (for example a format it cannot decode): the page says the picture could not be read, and nothing is sent.
- Someone who is not a Fleet admin asks for a photo by its address: they get no picture.
- Two Fleet admins add a photo to the same Site at about the same time: the last one saved wins.

## Requirements *(mandatory)*

### Functional Requirements

- **photo.one-per-site**: Each Site slug MUST have at most one photo. The photo belongs to the slug, so a Planned Site and the enrolled Site with the same slug share it.
- **photo.add-on-site-page**: The Site page, for an enrolled Site and for a Planned Site, MUST let a Fleet admin add a photo, from a file or, on a phone, from the camera.
- **photo.replace**: Adding a photo to a Site that has one MUST replace the old photo.
- **photo.delete**: The Site page MUST let a Fleet admin delete the Site's photo.
- **photo.shrink-before-send**: The browser MUST shrink a picture to at most 1600 pixels on its long side, as a JPEG, before it sends it.
- **photo.accepts-images-only**: The server MUST accept only a JPEG, PNG or WebP picture, judged by the file's own bytes and not by its name or declared type, and MUST refuse anything over 2 MB. A refused picture MUST leave the stored photo as it was, and the page MUST say why it was refused.
- **photo.site-page-shows**: The Site page MUST show the Site's photo large, or a button to add one when it has none.
- **photo.fleet-thumbnail**: The Fleet list MUST start each Site's row with a small thumbnail of its photo, or an empty placeholder of the same size when it has none.
- **photo.admins-only**: Seeing, adding and deleting a photo MUST need a signed-in Fleet admin. The Installer page's API MUST NOT return a photo or a link to one.
- **photo.kept-on-remove**: Removing a Site MUST NOT delete its photo.
- **photo.live-update**: Adding or deleting a photo MUST update every open Fleet list and Site page of every Fleet admin without a reload.
- **photo.not-in-repo**: Photos MUST be stored only in the app's database, never in the repository; tests MUST use generated pictures.

### Key Entities

- **Site photo**: one picture for one Site slug. It holds the picture, its type, who added it and when.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **outcome.add-under-30s**: A Fleet admin adds a photo from a phone camera to a Site in under 30 seconds, from opening the Site page.
- **outcome.find-by-look**: On a Fleet list of 10 Sites with photos, a Fleet admin picks the right Site from the thumbnails alone.
- **outcome.phone-photo-fits**: A typical phone camera photo (12 MP) is accepted on the first try, with no editing by the admin.

## Assumptions

- The fleet has tens of Sites, not thousands, so storing one shrunk picture per Site in the app's database is small (about 300 KB each).
- Fleet admins use a current Chrome, Edge, Safari or Firefox, which can all shrink a picture in the page.
- The photo is for Fleet admins only. Showing it to the Installer is out of scope.
- A removed Site's photo is kept on purpose: a slug is usually reused for the same client.
- The app's rule "the web app writes only `requests`, `reveals` and `planned_sites`" gains the Site photo. A photo is the app's own data and changes nothing on a Box, so it needs no Request and no worker change.
