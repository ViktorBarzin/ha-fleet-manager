import { createFileRoute } from "@tanstack/react-router";

import { STICK_ZIP } from "#/lib/stick";
import { stickZipFromImage } from "#/server/stick.server";

/**
 * GET /ha-fleet-usb.zip: the stick's files, for the Windows commands on the
 * USB stick page. Open like /ha-fleet-usb.img beside it: both hold only
 * public iPXE files and the boot server's address, no keys.
 */
export const Route = createFileRoute("/ha-fleet-usb.zip")({
	server: {
		handlers: {
			GET: async () =>
				new Response(await stickZipFromImage(), {
					headers: {
						"content-type": "application/zip",
						"content-disposition": `attachment; filename="${STICK_ZIP.fileName}"`,
						"cache-control": "public, max-age=3600",
					},
				}),
		},
	},
});
