import { createFileRoute } from "@tanstack/react-router";

import { appAuth } from "#/server/auth.server";
import { pool } from "#/server/db.server";
import { listSites } from "#/server/fleet.server";

/**
 * GET /api/sites: every Site's last status, for Fleet admins with a session
 * or an Authentik bearer token. A member who is not a Fleet admin gets 403.
 */
export const Route = createFileRoute("/api/sites")({
	server: {
		handlers: {
			GET: ({ request }) =>
				appAuth.handleApi(request, async (user) => {
					await appAuth.requireAdmin(user);
					return Response.json({ sites: await listSites(pool.getDb()) });
				}),
		},
	},
});
