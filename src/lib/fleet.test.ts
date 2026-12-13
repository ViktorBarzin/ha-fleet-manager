import { describe, expect, test } from "bun:test";

import {
	boxWarnings,
	cloudflareDomain,
	domainChoice,
	enrollInput,
	eventDetail,
	fleetDefault,
	kindLabel,
	parseRequest,
	requestColumns,
	siteStatus,
} from "./fleet";

const ID = "0123456789abcdef0123456789abcdef";

describe("the Enroll form", () => {
	const good = {
		slug: "site-1",
		service_tag: " abc1234 ",
		profile: "wyse-5070",
		location: "",
		timezone: "Europe/Sofia",
		own_domain: null,
	};

	test("upper-cases and trims the Service tag", () => {
		expect(enrollInput.parse(good).service_tag).toBe("ABC1234");
	});

	test.each([
		["slug", "a"],
		["slug", "-site"],
		["slug", "Site"],
		["slug", `s${"x".repeat(31)}`],
		["service_tag", "abc"],
		["service_tag", "ABC-123"],
		["profile", "../etc"],
		["profile", ".hidden"],
		["location", "x".repeat(501)],
		["timezone", "Mars/Olympus"],
		["timezone", ""],
		["own_domain", { domain: "example", host_prefix: "" }],
		["own_domain", { domain: "example.com", host_prefix: "-x" }],
	])("refuses a bad %s (%p)", (field, value) => {
		expect(enrollInput.safeParse({ ...good, [field]: value }).success).toBe(
			false,
		);
	});

	test("takes a 500-character location, a 31-character slug and an own domain", () => {
		const parsed = enrollInput.safeParse({
			...good,
			slug: `s${"x".repeat(30)}`,
			location: "x".repeat(500),
			own_domain: { domain: "example.com", host_prefix: "fleet-" },
		});
		expect(parsed.success).toBe(true);
	});
});

describe("a domain choice", () => {
	test.each([
		["", true],
		["fleet-", true],
		["a", true],
		[`a${"b".repeat(29)}`, true],
		[`a${"b".repeat(30)}`, false],
		["-fleet", false],
		["fleet.", false],
		["Fleet", false],
		[" fleet", false],
	])("host prefix %p ok: %p", (prefix, ok) => {
		expect(
			domainChoice.safeParse({ domain: "example.com", host_prefix: prefix })
				.success,
		).toBe(ok);
	});

	test.each([
		"localhost",
		"Example.com",
		"-x.example",
		"",
	])("refuses the domain %p", (domain) => {
		expect(domainChoice.safeParse({ domain, host_prefix: "" }).success).toBe(
			false,
		);
	});
});

describe("parseRequest", () => {
	test("round-trips every kind through the stored columns", () => {
		const requests = [
			{
				kind: "enroll",
				slug: "site-1",
				service_tag: "ABC1234",
				profile: "wyse-5070",
				location: "",
				timezone: "Europe/Sofia",
				own_domain: null,
			},
			{
				kind: "enroll",
				slug: "site-1",
				service_tag: "ABC1234",
				profile: "wyse-5070",
				location: "",
				timezone: "Europe/Sofia",
				own_domain: { domain: "example.org", host_prefix: "" },
			},
			{ kind: "remove", slug: "site-1" },
			{ kind: "run", slug: "site-1" },
			{ kind: "run", slug: null },
			{ kind: "rotate", slug: "site-1" },
			// reset.fleet-manager
			{ kind: "reset", slug: "sim1" },
			{
				kind: "default-domain",
				choice: { domain: "example.org", host_prefix: "fleet-" },
			},
			{
				kind: "default-domain",
				choice: { domain: "example.org", host_prefix: "" },
			},
			{
				kind: "site-domain",
				slug: "site-1",
				own_domain: { domain: "example.org", host_prefix: "box-" },
			},
			{ kind: "site-domain", slug: "site-1", own_domain: null },
			{
				kind: "exempt",
				slug: "site-1",
				address: "192.168.1.50",
				action: "add",
			},
			{
				kind: "exempt",
				slug: "site-1",
				address: "fd00:1::/64",
				action: "remove",
			},
			{ kind: "rename", slug: "site-1", to: "site-2" },
		] as const;
		for (const request of requests) {
			const { kind, slug, args } = requestColumns(request);
			expect(parseRequest(kind, slug, args)).toEqual({ ok: true, request });
		}
	});

	test("an own domain is stored flat, and following the default stores nothing", () => {
		expect(
			requestColumns({
				kind: "site-domain",
				slug: "site-1",
				own_domain: { domain: "example.org", host_prefix: "" },
			}),
		).toEqual({
			kind: "site-domain",
			slug: "site-1",
			args: { domain: "example.org", host_prefix: "" },
		});
		expect(
			requestColumns({ kind: "site-domain", slug: "site-1", own_domain: null }),
		).toEqual({ kind: "site-domain", slug: "site-1", args: {} });
	});

	const enrollArgs = {
		service_tag: "ABC1234",
		profile: "wyse-5070",
		location: "",
		timezone: "Europe/Sofia",
	};

	test.each([
		["an unknown kind", "reboot", "site-1", {}],
		["a removed kind", "use-domain", null, { domain: "example.org" }],
		["a removed move", "move", null, { domain: "example.org" }],
		["remove with no site", "remove", null, {}],
		["rotate with no site", "rotate", null, {}],
		["reset.fleet-manager: reset with no site", "reset", null, {}],
		[
			"reset.fleet-manager: reset with arguments",
			"reset",
			"sim1",
			{ force: "yes" },
		],
		["enroll with no site", "enroll", null, enrollArgs],
		["a bad slug", "run", "Bad Slug", {}],
		["extra arguments", "run", "site-1", { force: "yes" }],
		[
			"enroll with a domain but no host prefix",
			"enroll",
			"site-1",
			{ ...enrollArgs, domain: "example.org" },
		],
		[
			"enroll with a host prefix but no domain",
			"enroll",
			"site-1",
			{ ...enrollArgs, host_prefix: "x" },
		],
		[
			"enroll with a shell in the profile",
			"enroll",
			"site-1",
			{ ...enrollArgs, profile: "x;rm -rf /" },
		],
		[
			"default-domain with a site",
			"default-domain",
			"site-1",
			{ domain: "example.org", host_prefix: "" },
		],
		[
			"default-domain with a dot in the host prefix",
			"default-domain",
			null,
			{ domain: "example.org", host_prefix: "fleet." },
		],
		[
			"default-domain with a host prefix that starts with a dash",
			"default-domain",
			null,
			{ domain: "example.org", host_prefix: "-fleet" },
		],
		[
			"default-domain with no host prefix",
			"default-domain",
			null,
			{ domain: "example.org" },
		],
		["default-domain with nothing", "default-domain", null, {}],
		[
			"site-domain with no site",
			"site-domain",
			null,
			{ domain: "example.org", host_prefix: "" },
		],
		[
			"site-domain with a domain but no host prefix",
			"site-domain",
			"site-1",
			{ domain: "example.org" },
		],
		[
			"site-domain with a bad domain",
			"site-domain",
			"site-1",
			{ domain: "example", host_prefix: "" },
		],
		[
			"exempt with no site",
			"exempt",
			null,
			{ address: "192.168.1.50", action: "add" },
		],
		[
			"exempt with an IPv6 address that is not a /64",
			"exempt",
			"site-1",
			{ address: "fd00:1::5", action: "add" },
		],
		[
			"exempt with an IPv4 range",
			"exempt",
			"site-1",
			{ address: "192.168.1.0/24", action: "add" },
		],
		[
			"exempt with a flag for an address",
			"exempt",
			"site-1",
			{ address: "--remove", action: "add" },
		],
		[
			"exempt with another action",
			"exempt",
			"site-1",
			{ address: "192.168.1.50", action: "toggle" },
		],
		["exempt with no address", "exempt", "site-1", { action: "add" }],
	])("refuses %s", (_name, kind, slug, args) => {
		expect(parseRequest(kind, slug, args).ok).toBe(false);
	});

	test("an exempt address is stored in its one written form", () => {
		expect(
			parseRequest("exempt", "site-1", {
				address: "FD00:0001:0:0:1:2:3:4/64",
				action: "add",
			}),
		).toEqual({
			ok: true,
			request: {
				kind: "exempt",
				slug: "site-1",
				address: "fd00:1::/64",
				action: "add",
			},
		});
	});

	test("rename.request: a rename stores the new slug as args.to", () => {
		expect(
			requestColumns({ kind: "rename", slug: "site-a", to: "site-b" }),
		).toEqual({ kind: "rename", slug: "site-a", args: { to: "site-b" } });
		expect(kindLabel("rename")).toBe("Rename");
	});

	test("rename.slug-rules: the worker refuses a new slug that breaks the rules, the current slug, or no Site", () => {
		const refused: [string | null, unknown, string][] = [
			[
				"site-a",
				{ to: "Bad_Name" },
				"bad arguments for rename: to takes 2 to 31",
			],
			["site-a", { to: "site-a" }, "the new slug is the current one"],
			["site-a", {}, "bad arguments for rename"],
			["site-a", { to: "site-b", extra: "x" }, "bad arguments for rename"],
			[null, { to: "site-b" }, "rename needs a site"],
		];
		for (const [slug, args, reason] of refused) {
			const parsed = parseRequest("rename", slug, args);
			expect(parsed.ok).toBe(false);
			expect(parsed.ok ? "" : parsed.reason).toContain(reason);
		}
	});

	test("the History labels every kind, and names one it no longer runs", () => {
		expect(kindLabel("exempt")).toBe("Exempt a device");
		expect(kindLabel("default-domain")).toBe("Set fleet default");
		expect(kindLabel("site-domain")).toBe("Set Box domain");
		expect(kindLabel("enroll")).toBe("Add Site");
		expect(kindLabel("reset")).toBe("Reset");
		expect(kindLabel("use-domain")).toBe("use-domain");
	});
});

describe("siteStatus", () => {
	const good = {
		slug: "site-1",
		serial: "ABC1234",
		hostname: "fleet-site-1.example.com",
		domain: "example.com",
		host_prefix: "fleet-",
		follows_default: true,
		online: true,
		last_seen: "2026-12-09T10:00:00Z",
		run: {
			result: "ok",
			rc: 0,
			finished_at: "2026-12-09T09:58:00Z",
			release: "a".repeat(40),
			ha_version: "2026.12.1",
		},
		error: null,
	};

	test("takes the CLI's shape, with or without a Run", () => {
		expect(siteStatus.safeParse(good).success).toBe(true);
		expect(siteStatus.safeParse({ ...good, run: null }).success).toBe(true);
		expect(
			siteStatus.safeParse({
				...good,
				domain: "example.org",
				host_prefix: "",
				follows_default: false,
			}).success,
		).toBe(true);
	});

	test("refuses markup in fields that reach Slack", () => {
		expect(
			siteStatus.safeParse({
				...good,
				run: { ...good.run, ha_version: "<!channel>" },
			}).success,
		).toBe(false);
		expect(
			siteStatus.safeParse({
				...good,
				run: { ...good.run, release: "not-a-hash" },
			}).success,
		).toBe(false);
		expect(siteStatus.safeParse({ ...good, slug: "<x>" }).success).toBe(false);
		expect(siteStatus.safeParse({ ...good, domain: "<x>" }).success).toBe(
			false,
		);
		expect(siteStatus.safeParse({ ...good, host_prefix: "<x>" }).success).toBe(
			false,
		);
	});

	test("needs the domain fields the CLI prints", () => {
		const { follows_default: _, ...without } = good;
		expect(siteStatus.safeParse(without).success).toBe(false);
	});

	test("a Run from an old Box, without the disk fields, reads them as unknown", () => {
		const parsed = siteStatus.parse(good);
		expect(parsed.run).toMatchObject({
			secure_boot: null,
			encrypted: null,
			sealed: null,
		});
	});

	test("takes the disk fields as true, false or null", () => {
		const parsed = siteStatus.parse({
			...good,
			run: { ...good.run, secure_boot: false, encrypted: true, sealed: null },
		});
		expect(parsed.run).toMatchObject({
			secure_boot: false,
			encrypted: true,
			sealed: null,
		});
		expect(
			siteStatus.safeParse({
				...good,
				run: { ...good.run, encrypted: "yes" },
			}).success,
		).toBe(false);
	});
});

describe("siteStatus history and guard fields", () => {
	const good = {
		slug: "site-1",
		serial: "ABC1234",
		hostname: "fleet-site-1.example.com",
		domain: "example.com",
		host_prefix: "fleet-",
		follows_default: true,
		online: true,
		last_seen: "2026-12-09T10:00:00Z",
		run: null,
		error: null,
	};
	const event = {
		at: "2026-12-12T08:37:03Z",
		kind: "cable_in",
		message: "The network cable is back in.",
		clock_set: true,
		fields: { hop: "internet", seconds: "312" },
	};
	const blocked = {
		ip: "192.168.1.66",
		mac: "aa:bb:cc:dd:ee:ff",
		tier: "strict" as const,
		port: 22,
		until: "2026-12-12T09:37:03Z",
	};

	test("a row from an older CLI has none of them, and still parses", () => {
		const parsed = siteStatus.parse(good);
		expect(parsed.events).toBeUndefined();
		expect(parsed.blocked).toBeUndefined();
		expect(parsed.history_cursor).toBeUndefined();
		expect(parsed.history_gap).toBeUndefined();
	});

	test("takes events, the cursor, the gap and the blocked devices", () => {
		const parsed = siteStatus.parse({
			...good,
			events: [event, { ...event, kind: "reboot", fields: undefined }],
			history_cursor: "s=0a1b;i=2c;b=3d;m=4e;t=5f;x=60",
			history_gap: true,
			blocked: [
				blocked,
				{ ...blocked, tier: "general", port: undefined, mac: "" },
			],
		});
		expect(parsed.events).toEqual([
			event,
			{ ...event, kind: "reboot", fields: {} },
		]);
		expect(parsed.history_cursor).toBe("s=0a1b;i=2c;b=3d;m=4e;t=5f;x=60");
		expect(parsed.history_gap).toBe(true);
		expect(parsed.blocked).toHaveLength(2);
	});

	test("drops an event or a blocked device in the wrong shape and keeps the Site", () => {
		const parsed = siteStatus.parse({
			...good,
			events: [
				event,
				{ ...event, at: "yesterday" },
				{ ...event, kind: "<!channel>" },
				{ ...event, message: "x".repeat(1001) },
				{ ...event, fields: { "<b>": "x" } },
			],
			blocked: [
				blocked,
				{ ...blocked, tier: "ban" },
				{ ...blocked, ip: "<x>" },
			],
		});
		expect(parsed.events).toEqual([event]);
		expect(parsed.blocked).toEqual([blocked]);
	});

	test("reset.reports: takes the Reset and provisioning events, field names with digits and texts up to 1000 characters", () => {
		const provisioned = {
			at: "2026-12-12T09:40:00Z",
			kind: "provisioned",
			message: "Home Assistant is provisioned.",
			clock_set: true,
			fields: { golden_sha256: "a".repeat(64) },
		};
		const failed = {
			...provisioned,
			kind: "config_export_failed",
			fields: { reason: "x".repeat(1000) },
		};
		const parsed = siteStatus.parse({
			...good,
			events: [
				provisioned,
				failed,
				{ ...failed, fields: { reason: "x".repeat(1001) } },
				{ ...failed, fields: { "1st": "x" } },
			],
		});
		expect(parsed.events).toEqual([provisioned, failed]);
	});

	test("refuses a cursor with spaces or control characters", () => {
		expect(
			siteStatus.safeParse({ ...good, history_cursor: "s=1 i=2" }).success,
		).toBe(false);
	});
});

describe("boxWarnings", () => {
	const run = {
		result: "ok" as const,
		rc: 0,
		finished_at: null,
		release: null,
		ha_version: null,
		secure_boot: null,
		encrypted: null,
		sealed: null,
	};

	test("warns only on an explicit false", () => {
		expect(
			boxWarnings({ ...run, secure_boot: false, encrypted: false }),
		).toEqual(["Secure Boot is off", "Disk not encrypted"]);
		expect(boxWarnings({ ...run, secure_boot: true, encrypted: true })).toEqual(
			[],
		);
		expect(boxWarnings(run)).toEqual([]);
		expect(boxWarnings(null)).toEqual([]);
	});

	test("a Run stored before the disk fields existed warns about nothing", () => {
		const { secure_boot: _s, encrypted: _e, sealed: _x, ...old } = run;
		expect(boxWarnings(old)).toEqual([]);
	});
});

describe("cloudflareDomain", () => {
	const good = {
		domain: "example.com",
		status: "pending",
		account_id: ID,
		zone_id: ID,
	};

	test("takes the CLI's shape, whatever Cloudflare's status", () => {
		expect(cloudflareDomain.parse(good)).toEqual(good);
		expect(cloudflareDomain.parse({ ...good, status: "active" })).toEqual({
			...good,
			status: "active",
		});
	});

	test.each([
		["an upper-case domain", { ...good, domain: "Example.com" }],
		["markup in the status", { ...good, status: "<b>" }],
		["a short account ID", { ...good, account_id: "abc" }],
		["no zone ID", { ...good, zone_id: undefined }],
	])("refuses %s", (_name, value) => {
		expect(cloudflareDomain.safeParse(value).success).toBe(false);
	});
});

describe("fleetDefault", () => {
	const good = {
		domain: "example.com",
		host_prefix: "",
		account_id: ID,
		zone_id: ID,
	};

	test("takes the CLI's shape, with or without a host prefix", () => {
		expect(fleetDefault.parse(good)).toEqual(good);
		expect(fleetDefault.parse({ ...good, host_prefix: "fleet-" })).toEqual({
			...good,
			host_prefix: "fleet-",
		});
	});

	test("refuses a bad host prefix", () => {
		expect(
			fleetDefault.safeParse({ ...good, host_prefix: "a.b" }).success,
		).toBe(false);
	});
});

describe("eventDetail", () => {
	test("config.failure-shown: a Box event's reason shows beside its message", () => {
		expect(
			eventDetail({ reason: "pushing to the Site repo failed: timeout" }),
		).toBe("pushing to the Site repo failed: timeout");
		// The golden backup that was not used says why (golden scenario 6).
		expect(
			eventDetail({
				reason: "Home Assistant refused to restore it: password_incorrect",
			}),
		).toBe("Home Assistant refused to restore it: password_incorrect");
	});

	test("reset.reports: a backup's name shows, before any reason", () => {
		expect(eventDetail({ name: "Pre-Reset 2026-12-12T10:00:21Z" })).toBe(
			"Pre-Reset 2026-12-12T10:00:21Z",
		);
		expect(eventDetail({ name: "a", reason: "b" })).toBe("a: b");
	});

	test("other fields and empty values show nothing", () => {
		expect(eventDetail({})).toBeNull();
		expect(
			eventDetail({ by: "home-assistant", golden_sha256: "ab" }),
		).toBeNull();
		expect(eventDetail({ reason: " " })).toBeNull();
	});
});
