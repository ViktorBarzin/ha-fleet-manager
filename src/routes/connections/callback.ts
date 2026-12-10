import { createFileRoute } from "@tanstack/react-router";

import { appAuth } from "#/server/auth.server";
import { connectCallback } from "#/server/connect.server";

/** Where Cloudflare sends the Fleet admin back with a code; queues a connect. */
export const Route = createFileRoute("/connections/callback")({
	server: {
		handlers: {
			GET: ({ request }) =>
				appAuth.handleApi(request, () => connectCallback(request)),
		},
	},
});
