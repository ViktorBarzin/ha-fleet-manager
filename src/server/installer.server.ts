/**
 * The Installer page's data (GET /api/installer/sites): every Site in one
 * of four words, for the Installer's page on his own site. The caller holds
 * a bearer token, not a sign-in; the answer has no Service tag, login or log.
 */
import { createHash, timingSafeEqual } from "node:crypto";
import { errorResponse } from "@viktorbarzin/runtime";

import { fleetRows } from "#/lib/fleet-rows";
import { type InstallerSite, installerSites } from "#/lib/installer";
import { bootEntries } from "./boot.server";
import type { Db } from "./db.server";
import { bootSettings } from "./env.server";
import { latestEnrolls, listPlans, listSites, planView } from "./fleet.server";

function digest(value: string): Buffer {
	return createHash("sha256").update(value).digest();
}

/**
 * Null when the request carries `token` as its bearer token; otherwise the
 * answer to send. With no token configured the route does not exist.
 */
export function installerRejection(
	request: Request,
	token: string | null,
): Response | null {
	if (token === null)
		return errorResponse(404, "not_found", "There is nothing here.");
	const header = request.headers.get("authorization") ?? "";
	const given = /^Bearer (.+)$/.exec(header)?.[1] ?? "";
	// Equal-length digests, so the comparison takes the same time for any input.
	if (given !== "" && timingSafeEqual(digest(given), digest(token)))
		return null;
	return errorResponse(401, "unauthorized", "A valid token is required.", {
		"www-authenticate": "Bearer",
	});
}

export interface InstallerAnswer {
	/** When the worker last polled the Boxes; null before the first poll. */
	polled_at: string | null;
	sites: InstallerSite[];
}

export async function installerAnswer(
	db: Db,
	now: Date,
): Promise<InstallerAnswer> {
	const [sites, plans, boot] = await Promise.all([
		listSites(db),
		listPlans(db),
		bootEntries(bootSettings()),
	]);
	const enrolls = await latestEnrolls(
		db,
		plans.map((p) => p.slug),
	);
	const rows = fleetRows(
		{
			sites,
			plans: plans.map(planView),
			enrolls: Object.fromEntries(enrolls),
			entries: boot.ok ? [...boot.entries.values()] : [],
		},
		now,
	);
	const polled = sites.map((s) => s.polledAt).sort();
	return {
		polled_at: polled.at(-1) ?? null,
		sites: installerSites(rows, boot.ok ? boot.locations : new Map()),
	};
}
