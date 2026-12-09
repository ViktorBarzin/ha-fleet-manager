/**
 * A Box's enrollment events from the boot server (viktor/fleet-boot):
 * GET /api/admin/entries/<service tag>/events, newest first, with the read
 * token that works on the GET routes only.
 */
import { z } from "zod";

import { SERVICE_TAG_RE } from "#/lib/fleet";
import type { BootSettings } from "./env.server";

const eventsBody = z.object({
	events: z.array(
		z.object({
			id: z.number(),
			kind: z.string().max(64),
			detail: z.string().max(2000).nullable(),
			at: z.string().max(40),
		}),
	),
});

export type EnrollmentEvent = z.infer<typeof eventsBody>["events"][number];

export type EventsResult =
	| { ok: true; events: EnrollmentEvent[] }
	| { ok: false; reason: string };

export async function enrollmentEvents(
	settings: BootSettings | null,
	serviceTag: string,
): Promise<EventsResult> {
	if (settings === null)
		return { ok: false, reason: "the boot server is not configured" };
	if (!SERVICE_TAG_RE.test(serviceTag))
		return { ok: false, reason: "not a Service tag" };
	try {
		const response = await fetch(
			`${settings.url}/api/admin/entries/${serviceTag}/events`,
			{
				headers: { authorization: `Bearer ${settings.readToken}` },
				signal: AbortSignal.timeout(5_000),
			},
		);
		if (!response.ok)
			return {
				ok: false,
				reason: `the boot server answered ${response.status}`,
			};
		const parsed = eventsBody.safeParse(await response.json());
		if (!parsed.success)
			return { ok: false, reason: "the boot server answered something else" };
		// A Service tag enrolled again keeps its old events on the boot server;
		// the Site shows only those of its latest Enrollment (newest first, up to
		// and including the newest "allowed").
		const all = parsed.data.events;
		const start = all.findIndex((e) => e.kind === "allowed");
		const latest = start === -1 ? all : all.slice(0, start + 1);
		return {
			ok: true,
			events: latest.map(({ id, kind, detail, at }) => ({
				id,
				kind,
				detail,
				at,
			})),
		};
	} catch (err) {
		return {
			ok: false,
			reason: `the boot server did not answer: ${String(err)}`,
		};
	}
}
