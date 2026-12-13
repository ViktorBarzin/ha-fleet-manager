import { describe, expect, test } from "bun:test";

import type { FleetRequest } from "#/lib/fleet";
import { domainListInvocation, invocationFor, statusInvocation } from "./argv";

const BIN = "/usr/local/bin/homelab";

const enroll = {
	kind: "enroll",
	slug: "site-1",
	service_tag: "ABC1234",
	profile: "wyse-5070",
	location: "-dash first, street 1",
	timezone: "Europe/Sofia",
	own_domain: null,
} as const;

describe("invocationFor", () => {
	const cases: [string, FleetRequest, string[]][] = [
		[
			"enroll on the fleet default: no --domain",
			enroll,
			[
				"fleet",
				"add",
				"site-1",
				"ABC1234",
				"--profile=wyse-5070",
				"--location=-dash first, street 1",
				"--timezone=Europe/Sofia",
				"--no-vaultwarden",
			],
		],
		[
			"enroll without a location",
			{ ...enroll, location: "" },
			[
				"fleet",
				"add",
				"site-1",
				"ABC1234",
				"--profile=wyse-5070",
				"--timezone=Europe/Sofia",
				"--no-vaultwarden",
			],
		],
		[
			"enroll on an own domain with no prefix",
			{ ...enroll, own_domain: { domain: "example.org", host_prefix: "" } },
			[
				"fleet",
				"add",
				"site-1",
				"ABC1234",
				"--profile=wyse-5070",
				"--location=-dash first, street 1",
				"--timezone=Europe/Sofia",
				"--no-vaultwarden",
				"--domain=example.org",
				"--host-prefix=",
			],
		],
		[
			"enroll on an own domain with a prefix",
			{ ...enroll, own_domain: { domain: "example.org", host_prefix: "ha-" } },
			[
				"fleet",
				"add",
				"site-1",
				"ABC1234",
				"--profile=wyse-5070",
				"--location=-dash first, street 1",
				"--timezone=Europe/Sofia",
				"--no-vaultwarden",
				"--domain=example.org",
				"--host-prefix=ha-",
			],
		],
		[
			"remove",
			{ kind: "remove", slug: "site-1" },
			["fleet", "remove", "site-1", "--yes"],
		],
		["run one", { kind: "run", slug: "site-1" }, ["fleet", "run", "site-1"]],
		["run all", { kind: "run", slug: null }, ["fleet", "run", "--all"]],
		[
			"rotate",
			{ kind: "rotate", slug: "site-1" },
			["fleet", "tunnel", "rotate", "site-1"],
		],
		[
			"reset.fleet-manager: reset one Box, nothing on stdin",
			{ kind: "reset", slug: "sim1" },
			["fleet", "reset", "sim1"],
		],
		[
			"the fleet default",
			{
				kind: "default-domain",
				choice: { domain: "example.org", host_prefix: "fleet-" },
			},
			["fleet", "domain", "default", "example.org", "--host-prefix=fleet-"],
		],
		[
			"the fleet default with no prefix",
			{
				kind: "default-domain",
				choice: { domain: "example.org", host_prefix: "" },
			},
			["fleet", "domain", "default", "example.org", "--host-prefix="],
		],
		[
			"one Box on its own domain",
			{
				kind: "site-domain",
				slug: "site-1",
				own_domain: { domain: "example.org", host_prefix: "" },
			},
			["fleet", "domain", "set", "site-1", "example.org", "--host-prefix="],
		],
		[
			"one Box back to the fleet default",
			{ kind: "site-domain", slug: "site-1", own_domain: null },
			["fleet", "domain", "set", "site-1", "--default"],
		],
		[
			"exempt an address",
			{
				kind: "exempt",
				slug: "site-1",
				address: "192.168.1.50",
				action: "add",
			},
			["fleet", "exempt", "site-1", "192.168.1.50"],
		],
		[
			"end an exemption",
			{
				kind: "exempt",
				slug: "site-1",
				address: "fd00:1::/64",
				action: "remove",
			},
			["fleet", "exempt", "site-1", "fd00:1::/64", "--remove"],
		],
		[
			"rename.request: rename the Site, old slug then new",
			{ kind: "rename", slug: "site-a", to: "site-b" },
			["fleet", "rename", "site-a", "site-b"],
		],
	];

	test.each(cases)("%s", (_name, request, args) => {
		expect(invocationFor(BIN, request)).toEqual({
			argv: [BIN, ...args],
			stdin: null,
		});
	});
});

test("status passes each stored history cursor, one flag per Site", () => {
	expect(
		statusInvocation(BIN, [
			["site-1", "s=1;i=2"],
			["site-2", "s=3;i=4"],
		]),
	).toEqual({
		argv: [
			BIN,
			"fleet",
			"status",
			"--json",
			"--history-cursor",
			"site-1=s=1;i=2",
			"--history-cursor",
			"site-2=s=3;i=4",
		],
		stdin: null,
	});
});

test("the status and domain list calls ask for JSON", () => {
	expect(statusInvocation(BIN, [])).toEqual({
		argv: [BIN, "fleet", "status", "--json"],
		stdin: null,
	});
	expect(domainListInvocation(BIN)).toEqual({
		argv: [BIN, "fleet", "domain", "list", "--json"],
		stdin: null,
	});
});
