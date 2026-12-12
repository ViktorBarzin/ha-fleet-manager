/**
 * The Fleet's rows: every Site the status poll returned, then every Planned
 * Site it has not, each with its Stage. The Fleet page and the Installer
 * page show the same rows. Client safe: no server imports.
 */
import type { PlanView, RequestState, SiteStatus } from "./fleet";
import { type BootEntry, type Stage, siteStage } from "./stages";

export interface FleetInput {
	sites: { status: SiteStatus; polledAt: string }[];
	plans: PlanView[];
	/** Each Planned Site's newest Enroll Request, by slug. */
	enrolls: Record<string, { state: RequestState; at: string }>;
	/** The boot server's entries; empty while it cannot be read. */
	entries: BootEntry[];
}

export interface Row {
	slug: string;
	serial: string | null;
	status: SiteStatus | null;
	plan: PlanView | null;
	stage: Stage;
}

export function fleetRows(fleet: FleetInput, now: Date): Row[] {
	const entries = new Map(fleet.entries.map((e) => [e.serial, e]));
	const enrolled = new Set(fleet.sites.map((s) => s.status.slug));
	const rows: Row[] = fleet.sites.map(({ status, polledAt }) => ({
		slug: status.slug,
		serial: status.serial,
		status,
		plan: null,
		stage: siteStage({
			now,
			plan: null,
			enroll: null,
			entry: entries.get(status.serial) ?? null,
			events: null,
			status,
			polledAt,
		}),
	}));
	for (const plan of fleet.plans) {
		if (enrolled.has(plan.slug)) continue;
		rows.push({
			slug: plan.slug,
			serial: plan.serviceTag,
			status: null,
			plan,
			stage: siteStage({
				now,
				plan,
				enroll: fleet.enrolls[plan.slug] ?? null,
				entry: plan.serviceTag ? (entries.get(plan.serviceTag) ?? null) : null,
				events: null,
				status: null,
				polledAt: null,
			}),
		});
	}
	return rows.sort((a, b) => a.slug.localeCompare(b.slug));
}
