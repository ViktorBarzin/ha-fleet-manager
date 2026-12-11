import { describe, expect, test } from "bun:test";

import {
	boxHostname,
	canMoveBox,
	canSetDefault,
	defaultOptionLabel,
	domainLabel,
	domainRefusal,
	hostname,
	initialDefaultPick,
	ownDomainRefusal,
	prefixFor,
	SITE_PLACEHOLDER,
} from "./domains";
import type { CloudflareDomain, DomainChoice } from "./fleet";

const ID = "0123456789abcdef0123456789abcdef";

function zone(domain: string, status = "active"): CloudflareDomain {
	return { domain, status, account_id: ID, zone_id: ID };
}

const fleetDefault: DomainChoice = {
	domain: "b.example",
	host_prefix: "fleet-",
};

const DOMAINS = [
	zone("a.example", "pending"),
	zone("b.example"),
	zone("c.example"),
];

describe("hostname", () => {
	test("is the prefix, the slug and the domain", () => {
		expect(hostname(fleetDefault, "site-1")).toBe("fleet-site-1.b.example");
		expect(hostname({ domain: "c.example", host_prefix: "" }, "site-1")).toBe(
			"site-1.c.example",
		);
		expect(hostname(fleetDefault, SITE_PLACEHOLDER)).toBe(
			"fleet-<site>.b.example",
		);
	});
});

describe("boxHostname", () => {
	test("an own domain wins over the fleet default", () => {
		expect(
			boxHostname({ domain: "c.example", host_prefix: "" }, fleetDefault, "s1"),
		).toBe("s1.c.example");
	});

	test("with none, the fleet default; with no default either, nothing", () => {
		expect(boxHostname(null, fleetDefault, "s1")).toBe("fleet-s1.b.example");
		expect(boxHostname(null, null, "s1")).toBeNull();
	});
});

describe("defaultOptionLabel", () => {
	test("names the hostname the Box gets from the default", () => {
		expect(defaultOptionLabel(fleetDefault, "site-1")).toBe(
			"Fleet default (fleet-site-1.b.example)",
		);
		expect(defaultOptionLabel(fleetDefault, "")).toBe(
			"Fleet default (fleet-<site>.b.example)",
		);
	});

	test("says when there is no default yet", () => {
		expect(defaultOptionLabel(null, "site-1")).toBe(
			"Fleet default (not set yet)",
		);
	});
});

describe("domainLabel", () => {
	test("an active domain is its name", () => {
		expect(domainLabel(zone("b.example"))).toBe("b.example");
	});

	test("a pending one waits for nameservers; another status is named", () => {
		expect(domainLabel(zone("a.example", "pending"))).toBe(
			"a.example (waiting for nameservers)",
		);
		expect(domainLabel(zone("a.example", "moved"))).toBe(
			"a.example (not active: moved)",
		);
	});
});

describe("prefixFor", () => {
	test("the current prefix on the current domain, else none", () => {
		expect(prefixFor("b.example", fleetDefault)).toBe("fleet-");
		expect(prefixFor("c.example", fleetDefault)).toBe("");
		expect(prefixFor("b.example", null)).toBe("");
	});
});

describe("initialDefaultPick", () => {
	test("the fleet default when listed", () => {
		expect(initialDefaultPick(DOMAINS, fleetDefault)).toEqual(fleetDefault);
	});

	test("else the first active domain, with no prefix", () => {
		expect(initialDefaultPick(DOMAINS, null)).toEqual({
			domain: "b.example",
			host_prefix: "",
		});
		expect(
			initialDefaultPick(DOMAINS, { domain: "gone.example", host_prefix: "x" }),
		).toEqual({ domain: "b.example", host_prefix: "" });
	});

	test("else the first domain, and nothing in an empty list", () => {
		expect(initialDefaultPick([zone("a.example", "pending")], null)).toEqual({
			domain: "a.example",
			host_prefix: "",
		});
		expect(initialDefaultPick([], null)).toEqual({
			domain: "",
			host_prefix: "",
		});
	});
});

describe("domainRefusal", () => {
	test("takes an active listed domain with a valid or empty prefix", () => {
		expect(
			domainRefusal({ domain: "b.example", host_prefix: "" }, DOMAINS),
		).toBeNull();
		expect(
			domainRefusal({ domain: "c.example", host_prefix: "box-1" }, DOMAINS),
		).toBeNull();
	});

	test.each([
		[
			"an unlisted domain",
			{ domain: "x.example", host_prefix: "" },
			"x.example is not a domain the fleet's Cloudflare key sees",
		],
		[
			"a pending domain",
			{ domain: "a.example", host_prefix: "" },
			"a.example is not active on Cloudflare yet",
		],
		[
			"a prefix that starts with a dash",
			{ domain: "b.example", host_prefix: "-x" },
			"The host prefix takes letters, digits and dashes, and starts with a letter or digit.",
		],
		[
			"a prefix with a dot",
			{ domain: "b.example", host_prefix: "a.b" },
			"The host prefix takes letters, digits and dashes, and starts with a letter or digit.",
		],
	])("refuses %s", (_name, pick, reason) => {
		expect(domainRefusal(pick, DOMAINS)).toBe(reason);
	});

	test("following the default needs no listed domain", () => {
		expect(ownDomainRefusal(null, [])).toBeNull();
		expect(
			ownDomainRefusal({ domain: "a.example", host_prefix: "" }, DOMAINS),
		).toBe("a.example is not active on Cloudflare yet");
	});
});

describe("canSetDefault", () => {
	test("not while the pick is the current default", () => {
		expect(canSetDefault(fleetDefault, DOMAINS, fleetDefault)).toBe(false);
	});

	test("the default's domain with another prefix, or another active domain", () => {
		expect(
			canSetDefault(
				{ domain: "b.example", host_prefix: "" },
				DOMAINS,
				fleetDefault,
			),
		).toBe(true);
		expect(
			canSetDefault(
				{ domain: "c.example", host_prefix: "fleet-" },
				DOMAINS,
				fleetDefault,
			),
		).toBe(true);
		expect(canSetDefault(fleetDefault, DOMAINS, null)).toBe(true);
	});

	test("not for a domain that is not active, or a bad prefix", () => {
		expect(
			canSetDefault({ domain: "a.example", host_prefix: "" }, DOMAINS, null),
		).toBe(false);
		expect(
			canSetDefault({ domain: "c.example", host_prefix: "a." }, DOMAINS, null),
		).toBe(false);
	});
});

describe("canMoveBox", () => {
	const follower = {
		follows_default: true,
		domain: "b.example",
		host_prefix: "fleet-",
	};
	const own = { follows_default: false, domain: "c.example", host_prefix: "" };

	test("a Box that follows the default can take an own domain, even the default's", () => {
		expect(canMoveBox(null, DOMAINS, follower)).toBe(false);
		expect(
			canMoveBox({ domain: "c.example", host_prefix: "" }, DOMAINS, follower),
		).toBe(true);
		expect(
			canMoveBox(
				{ domain: "b.example", host_prefix: "fleet-" },
				DOMAINS,
				follower,
			),
		).toBe(true);
	});

	test("a Box with its own domain can go back to the default, or change it", () => {
		expect(canMoveBox(null, DOMAINS, own)).toBe(true);
		expect(
			canMoveBox({ domain: "c.example", host_prefix: "" }, DOMAINS, own),
		).toBe(false);
		expect(
			canMoveBox({ domain: "c.example", host_prefix: "box-" }, DOMAINS, own),
		).toBe(true);
	});

	test("never to a domain that is not active, or with a bad prefix", () => {
		expect(
			canMoveBox({ domain: "a.example", host_prefix: "" }, DOMAINS, follower),
		).toBe(false);
		expect(
			canMoveBox({ domain: "c.example", host_prefix: "-" }, DOMAINS, follower),
		).toBe(false);
	});
});
