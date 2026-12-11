import { describe, expect, test } from "bun:test";

import {
	canUse,
	domainLabel,
	domainRefusal,
	initialPick,
	prefixFor,
} from "./domains";
import type { CloudflareDomain, ConnectionView } from "./fleet";

const ID = "0123456789abcdef0123456789abcdef";

function zone(domain: string, status = "active"): CloudflareDomain {
	return { domain, status, account_id: ID, zone_id: ID };
}

const current: ConnectionView = {
	slot: "a",
	state: "current",
	domain: "b.example",
	host_prefix: "fleet-",
	account_id: ID,
	zone_id: ID,
};

const DOMAINS = [
	zone("a.example", "pending"),
	zone("b.example"),
	zone("c.example"),
];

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
		expect(prefixFor("b.example", current)).toBe("fleet-");
		expect(prefixFor("c.example", current)).toBe("");
		expect(prefixFor("b.example", null)).toBe("");
	});
});

describe("initialPick", () => {
	test("the current domain and prefix when listed", () => {
		expect(initialPick(DOMAINS, current)).toEqual({
			domain: "b.example",
			host_prefix: "fleet-",
		});
	});

	test("else the first active domain, with no prefix", () => {
		expect(initialPick(DOMAINS, null)).toEqual({
			domain: "b.example",
			host_prefix: "",
		});
		expect(
			initialPick(DOMAINS, { ...current, domain: "gone.example" }),
		).toEqual({ domain: "b.example", host_prefix: "" });
	});

	test("else the first domain, and nothing in an empty list", () => {
		expect(initialPick([zone("a.example", "pending")], null)).toEqual({
			domain: "a.example",
			host_prefix: "",
		});
		expect(initialPick([], current)).toEqual({ domain: "", host_prefix: "" });
	});
});

describe("domainRefusal", () => {
	test("takes an active listed domain with a valid or empty prefix", () => {
		expect(
			domainRefusal({ domain: "c.example", host_prefix: "" }, DOMAINS),
		).toBeNull();
		expect(
			domainRefusal({ domain: "c.example", host_prefix: "fleet-" }, DOMAINS),
		).toBeNull();
	});

	test.each([
		[
			"a domain not listed",
			{ domain: "d.example", host_prefix: "" },
			"d.example is not a domain the fleet's Cloudflare login sees",
		],
		[
			"a domain not active",
			{ domain: "a.example", host_prefix: "" },
			"a.example is not active on Cloudflare yet",
		],
		[
			"a prefix that starts with a dash",
			{ domain: "c.example", host_prefix: "-x" },
			"The host prefix takes letters, digits and dashes, and starts with a letter or digit.",
		],
		[
			"a prefix with a dot",
			{ domain: "c.example", host_prefix: "a.b" },
			"The host prefix takes letters, digits and dashes, and starts with a letter or digit.",
		],
	])("refuses %s", (_name, pick, reason) => {
		expect(domainRefusal(pick, DOMAINS)).toBe(reason);
	});
});

describe("canUse", () => {
	test("not while the pick is the current domain and prefix", () => {
		expect(
			canUse({ domain: "b.example", host_prefix: "fleet-" }, DOMAINS, current),
		).toBe(false);
	});

	test("the current domain with another prefix, or another active domain", () => {
		expect(
			canUse({ domain: "b.example", host_prefix: "" }, DOMAINS, current),
		).toBe(true);
		expect(
			canUse({ domain: "c.example", host_prefix: "" }, DOMAINS, current),
		).toBe(true);
		expect(
			canUse({ domain: "b.example", host_prefix: "" }, DOMAINS, null),
		).toBe(true);
	});

	test("not for a domain that is not active, or a bad prefix", () => {
		expect(
			canUse({ domain: "a.example", host_prefix: "" }, DOMAINS, current),
		).toBe(false);
		expect(
			canUse({ domain: "c.example", host_prefix: "-x" }, DOMAINS, current),
		).toBe(false);
	});
});
