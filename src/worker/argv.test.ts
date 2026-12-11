import { describe, expect, test } from "bun:test";

import type { FleetRequest } from "#/lib/fleet";
import {
	connectionDomainsInvocation,
	connectionListInvocation,
	invocationFor,
	statusInvocation,
} from "./argv";

const BIN = "/usr/local/bin/homelab";
const ID = "0123456789abcdef0123456789abcdef";
const TOKEN = "t".repeat(40);

describe("invocationFor", () => {
	const cases: [string, FleetRequest, string[], string | null][] = [
		[
			"enroll",
			{
				kind: "enroll",
				slug: "site-1",
				service_tag: "ABC1234",
				profile: "wyse-5070",
				location: "-dash first, street 1",
				timezone: "Europe/Sofia",
			},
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
			null,
		],
		[
			"enroll without a location",
			{
				kind: "enroll",
				slug: "site-1",
				service_tag: "ABC1234",
				profile: "wyse-5070",
				location: "",
				timezone: "Europe/Sofia",
			},
			[
				"fleet",
				"add",
				"site-1",
				"ABC1234",
				"--profile=wyse-5070",
				"--timezone=Europe/Sofia",
				"--no-vaultwarden",
			],
			null,
		],
		[
			"remove",
			{ kind: "remove", slug: "site-1" },
			["fleet", "remove", "site-1", "--yes"],
			null,
		],
		[
			"run one",
			{ kind: "run", slug: "site-1" },
			["fleet", "run", "site-1"],
			null,
		],
		["run all", { kind: "run", slug: null }, ["fleet", "run", "--all"], null],
		[
			"rotate",
			{ kind: "rotate", slug: "site-1" },
			["fleet", "tunnel", "rotate", "site-1"],
			null,
		],
		[
			"move one",
			{ kind: "move", slug: "site-1", domain: "example.org" },
			["fleet", "tunnel", "move", "site-1", "example.org"],
			null,
		],
		[
			"move all",
			{ kind: "move", slug: null, domain: "example.org" },
			["fleet", "tunnel", "move", "--all", "example.org"],
			null,
		],
		[
			"save-connection, the token on stdin only",
			{
				kind: "save-connection",
				domain: "example.com",
				host_prefix: "",
				account_id: ID,
				zone_id: ID,
				api_token: TOKEN,
			},
			[
				"fleet",
				"connection",
				"save",
				"--domain=example.com",
				"--host-prefix=",
				`--account-id=${ID}`,
				`--zone-id=${ID}`,
			],
			TOKEN,
		],
		[
			"promote-connection",
			{ kind: "promote-connection" },
			["fleet", "connection", "promote"],
			null,
		],
		[
			"use-domain",
			{ kind: "use-domain", domain: "example.org", host_prefix: "fleet-" },
			["fleet", "connection", "use", "example.org", "--host-prefix=fleet-"],
			null,
		],
		[
			"use-domain with no host prefix",
			{ kind: "use-domain", domain: "example.org", host_prefix: "" },
			["fleet", "connection", "use", "example.org", "--host-prefix="],
			null,
		],
	];

	test.each(cases)("%s", (_name, request, args, stdin) => {
		const invocation = invocationFor(BIN, request);
		expect(invocation).toEqual({ argv: [BIN, ...args], stdin });
		const argv = invocation.argv.join(" ");
		expect(argv).not.toContain(TOKEN);
	});
});

test("the status, connection list and connection domains calls ask for JSON", () => {
	expect(statusInvocation(BIN)).toEqual({
		argv: [BIN, "fleet", "status", "--json"],
		stdin: null,
	});
	expect(connectionListInvocation(BIN)).toEqual({
		argv: [BIN, "fleet", "connection", "list", "--json"],
		stdin: null,
	});
	expect(connectionDomainsInvocation(BIN)).toEqual({
		argv: [BIN, "fleet", "connection", "domains", "--json"],
		stdin: null,
	});
});
