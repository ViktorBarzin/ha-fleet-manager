import { createFileRoute } from "@tanstack/react-router";

import { appAuth } from "#/server/auth.server";
import { connectStart } from "#/server/connect.server";

/** Sign in with Cloudflare: keep the pending sign-in, then go to Cloudflare. */
export const Route = createFileRoute("/connections/connect")({
	server: {
		handlers: {
			GET: ({ request }) =>
				appAuth.handleApi(request, () => connectStart(request)),
		},
	},
});
