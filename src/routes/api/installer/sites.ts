import { createFileRoute } from "@tanstack/react-router";

import { pool } from "#/server/db.server";
import { installerPageToken } from "#/server/env.server";
import { installerAnswer, installerRejection } from "#/server/installer.server";

/**
 * GET /api/installer/sites: every Site in one of four words, for the
 * Installer page. A bearer token (INSTALLER_PAGE_TOKEN), not a sign-in:
 * the caller is the Installer's web site, not a person.
 */
export const Route = createFileRoute("/api/installer/sites")({
	server: {
		handlers: {
			GET: async ({ request }) => {
				const rejection = installerRejection(request, installerPageToken());
				if (rejection) return rejection;
				return Response.json(await installerAnswer(pool.getDb(), new Date()), {
					headers: { "cache-control": "no-store" },
				});
			},
		},
	},
});
