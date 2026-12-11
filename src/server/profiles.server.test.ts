import { afterAll, beforeEach, describe, expect, test } from "bun:test";

import { checkProfile, profileSource } from "./profiles.server";

let answer: { status: number; body: unknown } = { status: 200, body: [] };
let hits = 0;
const forgejo = Bun.serve({
	hostname: "127.0.0.1",
	port: 0,
	fetch() {
		hits += 1;
		return Response.json(answer.body, { status: answer.status });
	},
});
afterAll(() => forgejo.stop(true));

const url = `http://127.0.0.1:${forgejo.port}/api/v1/repos/ha-fleet/fleet/contents/profiles?ref=main`;
const listing = [
	{ name: "wyse-5070.yml", type: "file" },
	{ name: "sim-qemu.yml", type: "file" },
];

beforeEach(() => {
	answer = { status: 200, body: listing };
	hits = 0;
});

describe("profileSource", () => {
	test("lists the profiles and keeps them for the cache time", async () => {
		let now = 1_000;
		const source = profileSource({ url, cacheMs: 60_000 }, () => now);
		expect(await source.list()).toEqual({
			ok: true,
			profiles: ["sim-qemu", "wyse-5070"],
		});
		answer = { status: 200, body: [{ name: "nuc-12.yml", type: "file" }] };
		now += 59_000;
		expect(await source.list()).toEqual({
			ok: true,
			profiles: ["sim-qemu", "wyse-5070"],
		});
		expect(hits).toBe(1);
		now += 2_000;
		expect(await source.list()).toEqual({ ok: true, profiles: ["nuc-12"] });
		expect(hits).toBe(2);
	});

	test("an error answer says why and is not kept", async () => {
		const source = profileSource({ url, cacheMs: 60_000 });
		answer = { status: 503, body: {} };
		expect(await source.list()).toEqual({
			ok: false,
			reason: "Forgejo answered HTTP 503",
		});
		answer = { status: 200, body: listing };
		expect(await source.list()).toEqual({
			ok: true,
			profiles: ["sim-qemu", "wyse-5070"],
		});
	});

	test("a listing with no profiles, or no listing, is an error", async () => {
		const source = profileSource({ url, cacheMs: 0 });
		answer = { status: 200, body: [{ name: "README.md", type: "file" }] };
		expect(await source.list()).toEqual({
			ok: false,
			reason: "the fleet repo has no profiles",
		});
		answer = { status: 200, body: { message: "odd" } };
		expect(await source.list()).toEqual({
			ok: false,
			reason: "Forgejo answered something else",
		});
	});

	test("Forgejo out of reach is an error, not a crash", async () => {
		const source = profileSource({
			url: "http://127.0.0.1:1/profiles",
			cacheMs: 0,
		});
		const result = await source.list();
		expect(result.ok).toBe(false);
		if (!result.ok) expect(result.reason).toStartWith("Forgejo did not answer");
	});
});

describe("checkProfile", () => {
	test("passes a listed profile", async () => {
		const source = profileSource({ url, cacheMs: 0 });
		await checkProfile(source, "wyse-5070");
	});

	test("refuses a profile that is not listed, so a hand-made request cannot pass", async () => {
		const source = profileSource({ url, cacheMs: 0 });
		await expect(checkProfile(source, "wyze-5070")).rejects.toThrow(
			'Profile "wyze-5070" is not in the fleet repo. Pick one of: sim-qemu, wyse-5070.',
		);
	});

	test("refuses every profile while the list cannot be loaded", async () => {
		const source = profileSource({ url, cacheMs: 0 });
		answer = { status: 500, body: {} };
		await expect(checkProfile(source, "wyse-5070")).rejects.toThrow(
			"The profile list could not be loaded: Forgejo answered HTTP 500.",
		);
	});
});
