import { describe, expect, test } from "bun:test";

import {
	cloudflareDomain,
	enrollInput,
	KIND_LABELS,
	parseRequest,
	requestColumns,
	saveConnectionInput,
	siteHostname,
	siteStatus,
} from "./fleet";

const TOKEN = "A".repeat(40);
const ID = "0123456789abcdef0123456789abcdef";
const CLIENT_ID = "0f1e2d3c-4b5a-6978-8796-a5b4c3d2e1f0";
const SECRET = "cf-client-secret-0123456789abcdef";
const CODE = "cf-code.0123456789abcdef";
const VERIFIER = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";

describe("the Enroll form", () => {
	const good = {
		slug: "site-1",
		service_tag: " abc1234 ",
		profile: "wyse-5070",
		location: "",
		timezone: "Europe/Sofia",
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
	])("refuses a bad %s (%p)", (field, value) => {
		expect(enrollInput.safeParse({ ...good, [field]: value }).success).toBe(
			false,
		);
	});

	test("takes a 500-character location and a 31-character slug", () => {
		const parsed = enrollInput.safeParse({
			...good,
			slug: `s${"x".repeat(30)}`,
			location: "x".repeat(500),
		});
		expect(parsed.success).toBe(true);
	});
});

describe("Save connection", () => {
	const good = {
		domain: "example.com",
		host_prefix: "fleet-",
		account_id: ID,
		zone_id: ID,
		api_token: TOKEN,
	};

	test("takes an empty host prefix", () => {
		expect(
			saveConnectionInput.safeParse({ ...good, host_prefix: "" }).success,
		).toBe(true);
	});

	test.each([
		["domain", "localhost"],
		["domain", "Example.com"],
		["host_prefix", "fleet."],
		["account_id", "xyz"],
		["zone_id", ID.toUpperCase()],
		["api_token", "short"],
		["api_token", `${TOKEN} `],
	])("refuses a bad %s (%p)", (field, value) => {
		expect(
			saveConnectionInput.safeParse({ ...good, [field]: value }).success,
		).toBe(false);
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
			},
			{ kind: "remove", slug: "site-1" },
			{ kind: "run", slug: "site-1" },
			{ kind: "run", slug: null },
			{ kind: "rotate", slug: "site-1" },
			{ kind: "move", slug: "site-1", domain: "example.org" },
			{ kind: "move", slug: null, domain: "example.org" },
			{
				kind: "save-connection",
				domain: "example.com",
				host_prefix: "",
				account_id: ID,
				zone_id: ID,
				api_token: TOKEN,
			},
			{ kind: "promote-connection" },
			{ kind: "use-domain", domain: "example.org", host_prefix: "fleet-" },
			{ kind: "use-domain", domain: "example.org", host_prefix: "" },
		] as const;
		for (const request of requests) {
			const { kind, slug, args } = requestColumns(request);
			expect(parseRequest(kind, slug, args)).toEqual({ ok: true, request });
		}
	});

	test.each([
		["an unknown kind", "reboot", "site-1", {}],
		["remove with no site", "remove", null, {}],
		["rotate with no site", "rotate", null, {}],
		["enroll with no site", "enroll", null, {}],
		["a bad slug", "run", "Bad Slug", {}],
		["extra arguments", "run", "site-1", { force: "yes" }],
		["promote with a site", "promote-connection", "site-1", {}],
		["save-connection with a site", "save-connection", "site-1", {}],
		["move to a bad domain", "move", null, { domain: "-x" }],
		[
			"use-domain with a dot in the host prefix",
			"use-domain",
			null,
			{ domain: "example.org", host_prefix: "fleet." },
		],
		[
			"use-domain with a host prefix that starts with a dash",
			"use-domain",
			null,
			{ domain: "example.org", host_prefix: "-fleet" },
		],
		[
			"use-domain with a bad domain",
			"use-domain",
			null,
			{ domain: "example", host_prefix: "" },
		],
		[
			"use-domain with no host prefix",
			"use-domain",
			null,
			{ domain: "example.org" },
		],
		[
			"use-domain with a site",
			"use-domain",
			"site-1",
			{ domain: "example.org", host_prefix: "" },
		],
		[
			"enroll with a shell in the profile",
			"enroll",
			"site-1",
			{
				service_tag: "ABC1234",
				profile: "x;rm -rf /",
				location: "",
				timezone: "Europe/Sofia",
			},
		],
	])("refuses %s", (_name, kind, slug, args) => {
		expect(parseRequest(kind, slug, args).ok).toBe(false);
	});

	test("use-domain is labelled for the History", () => {
		expect(KIND_LABELS["use-domain"]).toBe("Use domain");
	});

	test("an old Save Cloudflare app is refused: infra sets the app now", () => {
		expect(
			parseRequest("save-cloudflare-app", null, {
				client_id: CLIENT_ID,
				client_secret: SECRET,
			}),
		).toEqual({
			ok: false,
			reason:
				"Save Cloudflare app no longer runs: infra sets the fleet's Cloudflare app (stacks/cloudflared)",
		});
		expect(KIND_LABELS["save-cloudflare-app"]).toBe("Save Cloudflare app");
	});

	test("an old connect is refused: the fleet's own token lists the domains now", () => {
		const refused = {
			ok: false as const,
			reason: "Cloudflare sign-in was removed; pick the domain on Connections",
		};
		expect(
			parseRequest("connect", null, {
				code: CODE,
				code_verifier: VERIFIER,
				redirect_uri: "https://fleet.example/connections/callback",
			}),
		).toEqual(refused);
		expect(parseRequest("connect", null, {})).toEqual(refused);
		expect(KIND_LABELS.connect).toBe("Connect Cloudflare");
	});

	test("a save-connection without its token, after the worker erased it, does not parse", () => {
		const result = parseRequest("save-connection", null, {
			domain: "example.com",
			host_prefix: "",
			account_id: ID,
			zone_id: ID,
		});
		expect(result.ok).toBe(false);
	});
});

describe("siteStatus", () => {
	const good = {
		slug: "site-1",
		serial: "ABC1234",
		hostname: "fleet-site-1.example.com",
		connection: "example.com",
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
	});
});

test("siteHostname tells two Connections on one domain apart", () => {
	const view = { account_id: ID, zone_id: ID, domain: "example.com" };
	expect(
		siteHostname(
			{ ...view, slot: "a", state: "current", host_prefix: "fleet-" },
			"site-1",
		),
	).toBe("fleet-site-1.example.com");
	expect(
		siteHostname(
			{ ...view, slot: "b", state: "next", host_prefix: "" },
			"site-1",
		),
	).toBe("site-1.example.com");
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
