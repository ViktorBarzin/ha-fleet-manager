/**
 * Server functions for the pages that deal with access: who is signed in,
 * and the sign-in and sign-out links. Nobody is approved into the fleet
 * manager from inside it: Fleet admins are the app's admins group, set in
 * Terraform (guard.server.ts).
 */
import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import type { AccessStatus } from "@viktorbarzin/auth";
import { z } from "zod";

import { appAuth } from "./auth.server";
import { isCloud, realtimeEnabled } from "./env.server";

/** What a page needs to know about the caller and the app's mode. */
export interface PageAccess extends AccessStatus {
	/** On Cloud: the edge signs people in, and there are no access requests. */
	cloud: boolean;
	/** Live updates over SSE; off when the connection budget is too small, and the UI refetches instead. */
	realtime: boolean;
	/** Sign in, then come back to the page that asked. */
	signInUrl: string;
	/** Sign out, then land on the page that asked; null when sign-out is not a link. */
	signOutUrl: string | null;
}

/** Who is signed in, whether they may use the app yet, and the links to sign in or out. */
export const getAccessStatus = createServerFn({ method: "GET" })
	.validator(z.object({ returnTo: z.string().max(2048) }))
	.handler(
		async ({ data }): Promise<PageAccess> => ({
			...(await appAuth.accessStatus(getRequest())),
			cloud: isCloud(),
			realtime: realtimeEnabled(),
			signInUrl: appAuth.signInUrl(data.returnTo),
			signOutUrl: appAuth.signOutUrl(data.returnTo),
		}),
	);

/** Ask Authentik again now (the pending page's "Check again"). */
export const recheckAccess = createServerFn({ method: "POST" }).handler(
	(): Promise<AccessStatus> =>
		appAuth.accessStatus(getRequest(), { recheck: true }),
);
