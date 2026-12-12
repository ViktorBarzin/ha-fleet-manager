/**
 * A Box's enrollment events from the boot server (viktor/fleet-boot):
 * GET /api/admin/entries/<service tag>/events, newest first, with the read
 * token that works on the GET routes only.
 */
import { z } from "zod";

import { SERVICE_TAG_RE } from "#/lib/fleet";
import type { BootEntry } from "#/lib/stages";
import type { BootSettings } from "./env.server";

const eventsBody = z.object({
	events: z.array(
		z.object({
			id: z.number(),
			kind: z.string().max(64),
			// A failure carries up to 8000 characters of the Box's log.
			detail: z.string().max(16000).nullable(),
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

const at = z.string().max(40);
const entryShape = z.object({
	serial: z.string().regex(SERVICE_TAG_RE),
	slug: z.string().max(31),
	state: z.enum(["allowed", "claimed", "ready", "failed"]),
	expires_at: at,
	created_at: at,
	last_seen_at: at.nullable(),
	claimed_at: at.nullable(),
	ready_at: at.nullable(),
	// A boot server from before Locked reports sends none.
	locked_at: at.nullable().optional(),
	location: z.string().max(500).optional(),
});
const entriesBody = z.object({ entries: z.array(z.unknown()) });

export type EntriesResult =
	| {
			ok: true;
			entries: Map<string, BootEntry>;
			/** Each entry's Location, for the Installer page only. */
			locations: Map<string, string>;
	  }
	| { ok: false; reason: string };

/**
 * Every boot server entry (GET /api/admin/entries), keyed by Service tag,
 * with only the fields a Stage reads; the Locations come apart, so the
 * Fleet's pages never carry them. An entry in another shape is dropped.
 */
export async function bootEntries(
	settings: BootSettings | null,
): Promise<EntriesResult> {
	if (settings === null)
		return { ok: false, reason: "the boot server is not configured" };
	try {
		const response = await fetch(`${settings.url}/api/admin/entries`, {
			headers: { authorization: `Bearer ${settings.readToken}` },
			signal: AbortSignal.timeout(5_000),
		});
		if (!response.ok)
			return {
				ok: false,
				reason: `the boot server answered ${response.status}`,
			};
		const parsed = entriesBody.safeParse(await response.json());
		if (!parsed.success)
			return { ok: false, reason: "the boot server answered something else" };
		const entries = new Map<string, BootEntry>();
		const locations = new Map<string, string>();
		for (const item of parsed.data.entries) {
			const entry = entryShape.safeParse(item);
			if (!entry.success) continue;
			const { location, ...stageFields } = entry.data;
			entries.set(stageFields.serial, stageFields);
			if (location) locations.set(stageFields.serial, location);
		}
		return { ok: true, entries, locations };
	} catch (err) {
		return {
			ok: false,
			reason: `the boot server did not answer: ${String(err)}`,
		};
	}
}
