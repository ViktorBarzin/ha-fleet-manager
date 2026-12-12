import { describe, expect, test } from "bun:test";

import type { SiteStatus } from "./fleet";
import { fleetRows } from "./fleet-rows";
import { installerSites } from "./installer";
import type { BootEntry } from "./stages";

const NOW = new Date("2026-12-09T12:00:00Z");
const POLLED = "2026-12-09T11:55:00Z";
const RUN = {
	result: "ok" as const,
	rc: 0,
	finished_at: "2026-12-09T11:50:00Z",
	release: "a".repeat(40),
	ha_version: "2026.12.1",
	secure_boot: null,
	encrypted: null,
	sealed: null,
};

function status(slug: string, over: Partial<SiteStatus> = {}): SiteStatus {
	return {
		slug,
		serial: `TAG${slug.length}${slug.replace(/[^a-z]/g, "").toUpperCase()}`,
		hostname: `${slug}.example.org`,
		domain: "example.org",
		host_prefix: "",
		follows_default: true,
		online: true,
		last_seen: "2026-12-09T11:54:00Z",
		run: RUN,
		error: null,
		...over,
	};
}

function entry(serial: string, over: Partial<BootEntry> = {}): BootEntry {
	return {
		serial,
		slug: "x",
		state: "ready",
		expires_at: "2027-01-08T10:00:00Z",
		created_at: "2026-12-01T10:00:00Z",
		last_seen_at: "2026-12-01T10:20:00Z",
		claimed_at: "2026-12-01T10:30:00Z",
		ready_at: "2026-12-01T10:45:00Z",
		locked_at: null,
		...over,
	};
}

function sitesOf(
	statuses: SiteStatus[],
	entries: BootEntry[] = [],
	locations: Record<string, string> = {},
) {
	const rows = fleetRows(
		{
			sites: statuses.map((s) => ({ status: s, polledAt: POLLED })),
			plans: [],
			enrolls: {},
			entries,
		},
		NOW,
	);
	return installerSites(rows, new Map(Object.entries(locations)));
}

describe("installerSites", () => {
	test("a Live Box works and links to its HA", () => {
		const live = status("alpha");
		const [site] = sitesOf([live], [entry(live.serial)], {
			[live.serial]: "Sofia, shop",
		});
		expect(site).toEqual({
			location: "Sofia, shop",
			state: "works",
			since: RUN.finished_at,
			url: "https://alpha.example.org",
			step: 6,
			steps: 6,
		});
	});

	test("a Box that does not answer is offline, since it was last seen", () => {
		const [site] = sitesOf([status("beta", { online: false })]);
		expect(site?.state).toBe("offline");
		expect(site?.since).toBe("2026-12-09T11:54:00Z");
	});

	test("a failed apply or a Locked Box needs a look", () => {
		const failed = status("gamma", {
			run: { ...RUN, result: "failed", rc: 2 },
		});
		const locked = status("delta", { online: false });
		const sites = sitesOf(
			[failed, locked],
			[
				entry(locked.serial, { locked_at: "2026-12-09T11:56:00Z" }),
				entry(failed.serial),
			],
		);
		expect(sites.map((s) => s.state)).toEqual(["needs_look", "needs_look"]);
	});

	test("a Planned Site is installing at step 1 of 6, named by its Location", () => {
		const rows = fleetRows(
			{
				sites: [],
				plans: [
					{
						slug: "epsilon",
						serviceTag: null,
						profile: "wyse-5070",
						location: "Plovdiv",
						timezone: "Europe/Sofia",
						ownDomain: null,
						createdBy: "admin",
						createdAt: "2026-12-09T09:00:00Z",
					},
				],
				enrolls: {},
				entries: [],
			},
			NOW,
		);
		const [site] = installerSites(rows, new Map());
		expect(site).toEqual({
			location: "Plovdiv",
			state: "installing",
			since: "2026-12-09T09:00:00Z",
			url: null,
			step: 1,
			steps: 6,
		});
	});

	test("a Box being installed is at the step it has not finished", () => {
		const fresh = status("zeta", { run: null });
		const [site] = sitesOf(
			[fresh],
			[
				entry(fresh.serial, {
					state: "claimed",
					ready_at: null,
				}),
			],
		);
		expect(site?.state).toBe("installing");
		expect(site?.step).toBe(5);
	});

	test("without a Location the row is named by its slug", () => {
		const [site] = sitesOf([status("eta")]);
		expect(site?.location).toBe("eta");
	});

	test("rows keep the Fleet's order and carry no Service tag or login", () => {
		const sites = sitesOf([status("b-site"), status("a-site")]);
		expect(sites.map((s) => s.location)).toEqual(["a-site", "b-site"]);
		expect(Object.keys(sites[0] ?? {}).sort()).toEqual(
			["location", "since", "state", "step", "steps", "url"].sort(),
		);
	});
});
