/**
 * Who may use the fleet manager: a Fleet admin, that is a member of the
 * app's admins group (`HA Fleet Admins`, AUTH_ADMINS_GROUP), re-checked
 * against Authentik within the last minute. Every server function and /api
 * route calls requireFleetAdmin first. A member of the users group alone is
 * refused: nobody is approved into this app from inside it.
 */
import type { AuthUser } from "@viktorbarzin/auth";

import { appAuth, requireMember } from "./auth.server";

export const FRESH_SIGN_IN_MS = 10 * 60 * 1000;

/** The Fleet admin, or ApiError 401 (not signed in) / 403 (not a Fleet admin). */
export async function requireFleetAdmin(request: Request): Promise<AuthUser> {
	const user = await requireMember(request);
	await appAuth.requireAdmin(user);
	return user;
}

/**
 * Null when this browser signed in within the last 10 minutes; otherwise
 * the link that makes Authentik ask for the password again and comes back
 * to `returnTo`. A bearer token never counts as a fresh sign-in.
 */
export async function staleSignIn(
	request: Request,
	user: AuthUser,
	returnTo: string,
	now = Date.now(),
): Promise<string | null> {
	if (user.via === "dev") return null;
	const again = appAuth.startUrl(returnTo, true);
	const auth = appAuth.getAuth();
	if (user.via !== "session" || !auth) return again;
	const found = await auth.api.getSession({
		headers: request.headers,
		query: { disableCookieCache: true, disableRefresh: true },
	});
	if (!found) return again;
	const age = now - new Date(found.session.createdAt).getTime();
	return age <= FRESH_SIGN_IN_MS ? null : again;
}
