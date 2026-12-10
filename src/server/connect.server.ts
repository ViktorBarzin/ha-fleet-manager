/**
 * Sign in with Cloudflare, the web app's half. GET /connections/connect
 * keeps a pending sign-in (state and PKCE verifier) and sends the Fleet
 * admin to Cloudflare. GET /connections/callback takes that sign-in back
 * once, for the same Fleet admin, within 10 minutes, and queues a `connect`
 * Request with the code; the worker's CLI swaps the code. No cookie: the
 * state row is the only record, and the code never reaches a log.
 */
import { and, eq, lt } from "drizzle-orm";

import {
	authorizeUrl,
	callbackUrl,
	connectPath,
	connectQuery,
	NO_APP,
	randomToken,
} from "#/lib/cloudflare";
import { OAUTH_CODE_RE } from "#/lib/fleet";
import { cloudflareSignIns } from "./db/schema.server";
import { type Db, pool } from "./db.server";
import { publicOrigin } from "./env.server";
import { enqueue, getCloudflareClientId } from "./fleet.server";
import { requireFleetAdmin, staleSignIn } from "./guard.server";

/** A pending sign-in older than this is refused and deleted. */
export const SIGN_IN_TTL_MS = 10 * 60 * 1000;
const CONNECTIONS = "/connections";

function expiredBefore(now: Date): Date {
	return new Date(now.getTime() - SIGN_IN_TTL_MS);
}

/** Keep a pending sign-in and return the Cloudflare URL that starts it. */
export async function startConnect(
	db: Db,
	opts: {
		who: string;
		clientId: string;
		origin: string;
		hostPrefix: string;
		domain: string | null;
		now?: Date;
	},
): Promise<string> {
	const now = opts.now ?? new Date();
	const state = randomToken();
	const verifier = randomToken();
	await db.transaction(async (tx) => {
		await tx
			.delete(cloudflareSignIns)
			.where(lt(cloudflareSignIns.createdAt, expiredBefore(now)));
		await tx.insert(cloudflareSignIns).values({
			state,
			codeVerifier: verifier,
			hostPrefix: opts.hostPrefix,
			domain: opts.domain,
			who: opts.who,
			createdAt: now,
		});
	});
	return authorizeUrl({
		clientId: opts.clientId,
		origin: opts.origin,
		state,
		verifier,
	});
}

/**
 * Take the Fleet admin's pending sign-in for `state`, once, expired or not;
 * delete every other expired one on the way.
 */
async function takeSignIn(db: Db, who: string, state: string, now: Date) {
	return db.transaction(async (tx) => {
		const [row] = await tx
			.delete(cloudflareSignIns)
			.where(
				and(eq(cloudflareSignIns.state, state), eq(cloudflareSignIns.who, who)),
			)
			.returning();
		await tx
			.delete(cloudflareSignIns)
			.where(lt(cloudflareSignIns.createdAt, expiredBefore(now)));
		return row ?? null;
	});
}

export type ConnectOutcome =
	| { ok: true; id: number }
	| { ok: false; reason: string };

/** The callback with a code: check the state, then queue `connect`. */
export async function finishConnect(
	db: Db,
	opts: {
		who: string;
		state: string;
		code: string;
		origin: string;
		now?: Date;
	},
): Promise<ConnectOutcome> {
	const now = opts.now ?? new Date();
	const row = await takeSignIn(db, opts.who, opts.state, now);
	if (row === null)
		return {
			ok: false,
			reason: "This sign-in is unknown or was used already. Start again.",
		};
	if (row.createdAt.getTime() < expiredBefore(now).getTime())
		return {
			ok: false,
			reason: "This sign-in is older than 10 minutes. Start again.",
		};
	const id = await enqueue(db, opts.who, {
		kind: "connect",
		code: opts.code,
		code_verifier: row.codeVerifier,
		redirect_uri: callbackUrl(opts.origin),
		host_prefix: row.hostPrefix,
		domain: row.domain,
	});
	return { ok: true, id };
}

export type CallbackParams =
	| { kind: "code"; code: string; state: string }
	| { kind: "error"; text: string; state: string | null };

/** What Cloudflare sent back, with a short text for the page when it is not a code. */
export function callbackParams(url: URL): CallbackParams {
	const state = url.searchParams.get("state");
	const error = url.searchParams.get("error");
	if (error !== null)
		return {
			kind: "error",
			text: /^[a-z_]{1,64}$/.test(error)
				? `Cloudflare answered ${error}`
				: "Cloudflare refused the sign-in",
			state,
		};
	if (state === null)
		return { kind: "error", text: "Cloudflare sent no state", state: null };
	const code = url.searchParams.get("code");
	if (code === null)
		return { kind: "error", text: "Cloudflare sent no code", state };
	if (!OAUTH_CODE_RE.test(code))
		return {
			kind: "error",
			text: "Cloudflare sent a code in another shape",
			state,
		};
	return { kind: "code", code, state };
}

function redirect(location: string, status: 302 | 303): Response {
	return new Response(null, {
		status,
		headers: { location, "cache-control": "no-store" },
	});
}

/** Back to the Connections page with a note it shows. */
function back(note: { connect: "queued" } | { connect_error: string }) {
	return redirect(`${CONNECTIONS}?${new URLSearchParams(note)}`, 303);
}

/**
 * GET /connections/connect?host_prefix=&domain=. A stale sign-in signs in
 * again and comes back here with the same checked query.
 */
export async function connectStart(request: Request): Promise<Response> {
	const user = await requireFleetAdmin(request);
	const query = connectQuery.safeParse(
		Object.fromEntries(new URL(request.url).searchParams),
	);
	if (!query.success)
		return back({ connect_error: "The host prefix or domain is not valid." });
	const again = await staleSignIn(request, user, connectPath(query.data));
	if (again) return redirect(again, 302);
	const origin = publicOrigin();
	if (origin === null)
		return back({ connect_error: "The app's public address is not set." });
	const db = pool.getDb();
	const clientId = await getCloudflareClientId(db);
	if (clientId === null) return back({ connect_error: NO_APP });
	const target = await startConnect(db, {
		who: user.username,
		clientId,
		origin,
		hostPrefix: query.data.host_prefix,
		domain: query.data.domain,
	});
	return redirect(target, 302);
}

/** GET /connections/callback?code=&state= (or ?error=), from Cloudflare. */
export async function connectCallback(request: Request): Promise<Response> {
	const user = await requireFleetAdmin(request);
	const db = pool.getDb();
	const params = callbackParams(new URL(request.url));
	if (params.kind === "error") {
		if (params.state !== null)
			await takeSignIn(db, user.username, params.state, new Date());
		return back({ connect_error: params.text });
	}
	const origin = publicOrigin();
	if (origin === null)
		return back({ connect_error: "The app's public address is not set." });
	const done = await finishConnect(db, {
		who: user.username,
		state: params.state,
		code: params.code,
		origin,
	});
	return done.ok
		? back({ connect: "queued" })
		: back({ connect_error: done.reason });
}
