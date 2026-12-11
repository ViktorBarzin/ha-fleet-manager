import { describe, expect, test } from "bun:test";

import { domainChoice, parseDomains } from "./domain-choice";

const T0 = new Date("2026-12-11T10:00:00Z");
const minutes = (n: number) => new Date(T0.getTime() + n * 60_000);
const DONE = [
	"homelab fleet: swapping the code",
	"homelab fleet: the sign-in waits in Vault for 10 minutes",
	"domains: ranina.com viktorbarzin.me",
].join("\n");

describe("parseDomains", () => {
	test("reads the names on the domains line", () => {
		expect(parseDomains(DONE)).toEqual(["ranina.com", "viktorbarzin.me"]);
	});

	test("takes the last domains line, and drops names that are not domains", () => {
		expect(
			parseDomains(
				"domains: old.example\nprogress\ndomains: a.example  Bad b.example -x.org\n",
			),
		).toEqual(["a.example", "b.example"]);
	});

	test.each([
		["no domains line", "did it\nall fine"],
		["the word inside another line", "seen domains: a.example"],
		["an empty list", "domains: "],
	])("finds none with %s", (_name, output) => {
		expect(parseDomains(output)).toEqual([]);
	});
});

describe("domainChoice", () => {
	const done = { state: "done" as const, output: DONE, finishedAt: T0 };

	test("none without a connect", () => {
		expect(domainChoice(null, false, T0)).toEqual({ state: "none" });
	});

	test.each(["queued", "running"] as const)("reading while %s", (state) => {
		expect(
			domainChoice({ state, output: "", finishedAt: null }, false, T0),
		).toEqual({ state: "reading" });
	});

	test("ready with the domains until 10 minutes after the connect finished", () => {
		expect(domainChoice(done, false, minutes(9))).toEqual({
			state: "ready",
			domains: ["ranina.com", "viktorbarzin.me"],
			expiresAt: minutes(10).toISOString(),
		});
		expect(domainChoice(done, false, minutes(10))).toEqual({ state: "none" });
	});

	test("none once the admin used a domain after it", () => {
		expect(domainChoice(done, true, minutes(1))).toEqual({ state: "none" });
	});

	test("a done connect that printed no domain failed", () => {
		expect(
			domainChoice({ ...done, output: "did it" }, false, minutes(1)),
		).toEqual({
			state: "failed",
			reason: "Cloudflare showed this sign-in no domain.",
		});
	});

	test("a failed connect gives its last line, not the worker's exit code", () => {
		expect(
			domainChoice(
				{
					state: "failed",
					output:
						"homelab fleet: swapping the code\nhomelab fleet: Cloudflare refused the code: invalid_grant\n\nexit code 1",
					finishedAt: T0,
				},
				false,
				minutes(1),
			),
		).toEqual({
			state: "failed",
			reason: "homelab fleet: Cloudflare refused the code: invalid_grant",
		});
	});

	test("a failure is shown for 10 minutes, then the page starts over", () => {
		const failed = {
			state: "failed" as const,
			output: "refused: bad arguments",
			finishedAt: T0,
		};
		expect(domainChoice(failed, false, minutes(9)).state).toBe("failed");
		expect(domainChoice(failed, false, minutes(10))).toEqual({
			state: "none",
		});
	});

	test("a long reason is cut, and an empty output still says something", () => {
		const long = domainChoice(
			{ state: "failed", output: "x".repeat(500), finishedAt: T0 },
			false,
			T0,
		);
		expect(long.state === "failed" && long.reason.length).toBe(200);
		expect(
			domainChoice({ state: "failed", output: "", finishedAt: T0 }, false, T0),
		).toEqual({ state: "failed", reason: "The sign-in failed." });
	});
});
