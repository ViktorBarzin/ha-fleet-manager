import { describe, expect, test } from "bun:test";

import {
	blockReason,
	exemptAddress,
	exemptAddressOf,
	exemptList,
	formatDuration,
} from "./guard";

describe("exemptAddress", () => {
	test.each([
		["192.168.1.50", "192.168.1.50"],
		[" 10.0.0.1 ", "10.0.0.1"],
		["0.0.0.0", "0.0.0.0"],
		["255.255.255.255", "255.255.255.255"],
		["fd00:1::/64", "fd00:1::/64"],
		["FD00:0001:0000:0000::/64", "fd00:1::/64"],
		["2001:db8:aa:bb::/64", "2001:db8:aa:bb::/64"],
		// The host part of a /64 is dropped: the guard counts the whole /64.
		["2001:db8:aa:bb:1:2:3:4/64", "2001:db8:aa:bb::/64"],
		["2001:0:0:1::/64", "2001:0:0:1::/64"],
		["fd00::/64", "fd00::/64"],
	])("takes %p as %p", (input, canonical) => {
		expect(exemptAddress(input)).toBe(canonical);
	});

	test.each([
		"",
		"192.168.1",
		"192.168.1.256",
		"192.168.01.5",
		"192.168.1.5/24",
		"192.168.1.5/32",
		"fd00:1::5",
		"fd00:1::/48",
		"fd00:1::/128",
		"fd00:1:::/64",
		"fd00::1::/64",
		"1:2:3:4:5:6:7:8:9/64",
		"fe80::1%eth0/64",
		"::ffff:1.2.3.4/64",
		"--remove",
		"example.com",
	])("refuses %p", (input) => {
		expect(exemptAddress(input)).toBeNull();
	});
});

describe("exemptAddressOf", () => {
	test("an IPv4 source is its own address; an IPv6 one is its /64", () => {
		expect(exemptAddressOf("192.168.1.50")).toBe("192.168.1.50");
		expect(exemptAddressOf("2001:db8:aa:bb:1:2:3:4")).toBe(
			"2001:db8:aa:bb::/64",
		);
		expect(exemptAddressOf("2001:db8:aa:bb::/64")).toBe("2001:db8:aa:bb::/64");
	});

	test("anything else has none", () => {
		expect(exemptAddressOf("not an ip")).toBeNull();
		expect(exemptAddressOf("2001:db8::/48")).toBeNull();
	});
});

describe("exemptList", () => {
	test("an address added and done is exempt; one removed after is gone", () => {
		expect(
			exemptList([
				{ address: "10.0.0.1", action: "add", state: "done" },
				{ address: "10.0.0.2", action: "add", state: "done" },
				{ address: "10.0.0.2", action: "remove", state: "done" },
			]),
		).toEqual([{ address: "10.0.0.1", state: "exempt" }]);
	});

	test("a queued or running Request shows what it will do; a failed one changes nothing", () => {
		expect(
			exemptList([
				{ address: "10.0.0.1", action: "add", state: "done" },
				{ address: "10.0.0.1", action: "remove", state: "running" },
				{ address: "10.0.0.2", action: "add", state: "queued" },
				{ address: "10.0.0.3", action: "add", state: "failed" },
				{ address: "10.0.0.4", action: "add", state: "done" },
				{ address: "10.0.0.4", action: "remove", state: "failed" },
			]),
		).toEqual([
			{ address: "10.0.0.1", state: "removing" },
			{ address: "10.0.0.2", state: "adding" },
			{ address: "10.0.0.4", state: "exempt" },
		]);
	});

	test("a finished Request after a queued one settles it", () => {
		expect(
			exemptList([
				{ address: "10.0.0.1", action: "add", state: "done" },
				{ address: "10.0.0.1", action: "remove", state: "done" },
			]),
		).toEqual([]);
	});
});

describe("blockReason", () => {
	test("says each tier in plain words, with the port for strict", () => {
		expect(blockReason({ tier: "strict", port: 22 })).toBe(
			"Too many connections to the Box's SSH (port 22)",
		);
		expect(blockReason({ tier: "strict", port: 22222 })).toBe(
			"Too many connections to HA OS SSH (port 22222)",
		);
		expect(blockReason({ tier: "strict", port: 4357 })).toBe(
			"Too many connections to the HA OS observer (port 4357)",
		);
		expect(blockReason({ tier: "strict", port: 1234 })).toBe(
			"Too many connections to port 1234",
		);
		expect(blockReason({ tier: "strict", port: null })).toBe(
			"Too many connections to a login port",
		);
		expect(blockReason({ tier: "general" })).toBe(
			"Too many connections to Home Assistant",
		);
		expect(blockReason({ tier: "scan" })).toBe(
			"Scanned Home Assistant for open ports",
		);
	});
});

describe("formatDuration", () => {
	test.each([
		[0, "0 min"],
		[59_000, "0 min"],
		[45 * 60_000, "45 min"],
		[60 * 60_000, "1 h"],
		[61 * 60_000, "1 h 1 min"],
		[(25 * 60 + 5) * 60_000, "25 h 5 min"],
		[(49 * 60 + 5) * 60_000, "2 days 1 h"],
		[48 * 3_600_000, "2 days"],
	])("%p ms is %p", (ms, text) => {
		expect(formatDuration(ms)).toBe(text);
	});
});
