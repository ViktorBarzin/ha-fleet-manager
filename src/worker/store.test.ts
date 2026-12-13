/**
 * The worker's read of the fleet backup store: the pruning rules alone, then
 * the whole read against a fake WebDAV store and a real Postgres
 * (TEST_DATABASE_URL).
 */
import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
} from "bun:test";

import { backupStatus, siteStatus } from "#/server/db/schema.server";
import { adminUrl, testDb } from "#/test/db";
import {
	FAKE_ADMIN_PASSWORD,
	type FakeWebdav,
	haBackup,
	startFakeWebdav,
} from "#/test/fake-webdav";
import { backupsToPrune, pollStore, type SiteBackup } from "./store";

const NOW = new Date("2026-12-12T12:00:00Z");
const DAY = 24 * 60 * 60 * 1000;
const SHA = "ab".repeat(32);

function backup(
	base: string,
	kind: SiteBackup["kind"],
	daysAgo: number,
): SiteBackup {
	return { base, kind, date: new Date(NOW.getTime() - daysAgo * DAY) };
}

describe("backupsToPrune", () => {
	test("backup.keeps-four: keeps the 4 newest weekly backups, whichever instance made them, and never one made by hand", () => {
		const weekly = Array.from({ length: 6 }, (_, i) =>
			backup(`w${i}`, "weekly", i * 7),
		);
		const byHand = backup("hand", "by-hand", 100);
		// Out of order on purpose: the store lists by name, not by date.
		const pruned = backupsToPrune([byHand, ...weekly.reverse()], NOW);
		expect(pruned.map((b) => b.base).sort()).toEqual(["w4", "w5"]);
	});

	test("backup.pre-reset-30d: deletes a pre-Reset backup older than 30 days and keeps a newer one", () => {
		const pruned = backupsToPrune(
			[
				backup("old", "pre-reset", 31),
				backup("new", "pre-reset", 29),
				backup("hand", "by-hand", 400),
			],
			NOW,
		);
		expect(pruned.map((b) => b.base)).toEqual(["old"]);
	});

	test("backup.keeps-four: 4 or fewer weekly backups are all kept", () => {
		const weekly = Array.from({ length: 4 }, (_, i) =>
			backup(`w${i}`, "weekly", i * 7),
		);
		expect(backupsToPrune(weekly, NOW)).toEqual([]);
	});
});

let t: Awaited<ReturnType<typeof testDb>>;
let store: FakeWebdav;

beforeAll(async () => {
	store = startFakeWebdav();
	if (adminUrl) t = await testDb("store_test");
});
afterAll(async () => {
	store.stop();
	if (adminUrl) await t.drop();
});
beforeEach(async () => {
	store.files.clear();
	store.modified.clear();
	store.seen.length = 0;
	store.failListing = null;
	store.failGets = null;
	store.answerNext.length = 0;
	if (adminUrl) {
		await t.db.delete(backupStatus);
		await t.db.delete(siteStatus);
	}
});

function settings(password = FAKE_ADMIN_PASSWORD) {
	return {
		url: `${store.url}/`,
		adminPassword: password,
		quotaBytes: 10_737_418_240,
	};
}

async function rows() {
	const all = await t.db.select().from(backupStatus);
	all.sort((a, b) => (a.slug < b.slug ? -1 : 1));
	return Object.fromEntries(all.map((row) => [row.slug, row]));
}

function golden(made_at?: string) {
	store.files.set(`golden/${SHA}.tar`, "g".repeat(500));
	store.files.set(`golden/${"cd".repeat(32)}.tar`, "o".repeat(50));
	store.files.set(
		"golden/current.json",
		JSON.stringify({
			sha256: SHA,
			key: "golden-key-example",
			owner_username: "owner",
			owner_password: "owner-password-example",
			...(made_at ? { made_at } : {}),
			saved_at: "2026-12-10T08:00:00Z",
			saved_by: "fleet-admin-1",
		}),
	);
}

describe.skipIf(!adminUrl)("pollStore", () => {
	test("backup.keeps-four, backup.pre-reset-30d: prunes each Site's folder, then stores sizes, newest backups, totals and the golden backup", async () => {
		const weekly = Array.from({ length: 8 }, (_, i) =>
			haBackup(store.files, "sim1", {
				name: "Automatic backup 2026.12.2",
				date: new Date(NOW.getTime() - (i + 1) * DAY).toISOString(),
				automatic: true,
				// The oldest five from the instance before a Reset: one of them stays.
				instance: i >= 3 ? "instance-old" : "instance-new",
			}),
		);
		const oldPreReset = haBackup(store.files, "sim1", {
			name: "Pre-Reset 2026-11-01T09:30:00Z",
			date: "2026-11-01T09:30:00+00:00",
			automatic: false,
		});
		const preReset = haBackup(store.files, "sim1", {
			name: "Pre-Reset 2026-12-11T20:00:00Z",
			date: "2026-12-11T20:00:00+00:00",
			automatic: false,
		});
		haBackup(store.files, "sim1", {
			name: "Before the new dashboard",
			date: "2026-01-01T10:00:00+02:00",
			automatic: false,
		});
		// An upload in progress: its metadata comes after the tar.
		store.files.set("sites/sim1/Automatic_backup_uploading.tar", "u".repeat(7));
		haBackup(store.files, "site-2", {
			name: "Automatic backup 2026.12.2",
			date: "2026-12-12T02:00:00+02:00",
			automatic: true,
			size: 40,
		});
		golden("2026-12-09T18:00:00Z");

		const result = await pollStore(t.db, settings(), { now: NOW });

		expect(result.deleted.sort()).toEqual(
			[...weekly.slice(4), oldPreReset]
				.map((base) => `sites/sim1/${base}`)
				.sort(),
		);
		for (const base of [...weekly.slice(4), oldPreReset]) {
			expect(store.files.has(`sites/sim1/${base}.tar`)).toBe(false);
			expect(store.files.has(`sites/sim1/${base}.metadata.json`)).toBe(false);
		}
		expect(store.files.has(`sites/sim1/${preReset}.tar`)).toBe(true);
		expect(store.files.has("sites/sim1/Automatic_backup_uploading.tar")).toBe(
			true,
		);

		const stored = await rows();
		expect(Object.keys(stored)).toEqual([
			"_golden",
			"_store",
			"sim1",
			"site-2",
		]);
		const sim1Bytes = [...store.files]
			.filter(([key]) => key.startsWith("sites/sim1/"))
			.reduce((sum, [, body]) => sum + body.length, 0);
		expect(stored.sim1?.bytes).toBe(sim1Bytes);
		expect(stored.sim1?.newestAt?.toISOString()).toBe(
			"2026-12-11T20:00:00.000Z",
		);
		expect(stored["site-2"]?.newestAt?.toISOString()).toBe(
			"2026-12-12T00:00:00.000Z",
		);
		const total = [...store.files.values()].reduce(
			(sum, body) => sum + body.length,
			0,
		);
		expect(stored._store?.bytes).toBe(total);
		expect(stored._store?.quotaBytes).toBe(10_737_418_240);
		expect(stored._store?.readAt.toISOString()).toBe(NOW.toISOString());
		// golden.shown: no key and no owner login in the database.
		expect(stored._golden?.golden).toEqual({
			sha256: SHA,
			made_at: "2026-12-09T18:00:00Z",
			saved_at: "2026-12-10T08:00:00Z",
			saved_by: "fleet-admin-1",
		});
		expect(stored._golden?.bytes).toBe(500);
		expect(JSON.stringify(stored)).not.toContain("password");
		expect(JSON.stringify(stored)).not.toContain("golden-key");
	});

	test("backup.pre-reset-30d: names with a colon are deleted by their encoded path", async () => {
		const base = haBackup(store.files, "sim1", {
			name: "Pre-Reset 2026-11-01T09:30:00Z",
			date: "2026-11-01T09:30:00+00:00",
			automatic: false,
		});
		await pollStore(t.db, settings(), { now: NOW });
		expect(store.seen).toContain(`DELETE /all/sites/sim1/${base}.tar`);
		expect(store.seen).toContain(
			`DELETE /all/sites/sim1/${base}.metadata.json`,
		);
		expect(store.files.size).toBe(0);
	});

	test("backup.quota: a .tar without metadata is deleted once it is a day old; a newer one may still be uploading", async () => {
		const kept = haBackup(store.files, "sim1", {
			name: "Automatic backup 2026.12.2",
			date: "2026-12-12T02:00:00Z",
			automatic: true,
		});
		// A Pre-Reset upload cut off two days ago, and a weekly one under way.
		const cutOff =
			"sites/sim1/Pre-Reset_2026-12-10T09:30:00Z_2026-12-10_09.30_00000000.tar";
		const uploading =
			"sites/sim1/Automatic_backup_2026.12.2_2026-12-12_11.30_00000000.tar";
		store.files.set(cutOff, "c".repeat(40));
		store.modified.set(cutOff, new Date(NOW.getTime() - 2 * DAY));
		store.files.set(uploading, "u".repeat(30));
		store.modified.set(uploading, new Date(NOW.getTime() - 30 * 60_000));
		// The day counts from the store's time, not the backup's name.
		const justUnder = "sites/sim1/by_hand.tar";
		store.files.set(justUnder, "h".repeat(20));
		store.modified.set(justUnder, new Date(NOW.getTime() - DAY + 60_000));

		const result = await pollStore(t.db, settings(), { now: NOW });
		expect(store.seen).toContain(`DELETE /all/${cutOff}`);
		expect([...store.files.keys()].sort()).toEqual(
			[
				`sites/sim1/${kept}.metadata.json`,
				`sites/sim1/${kept}.tar`,
				justUnder,
				uploading,
			].sort(),
		);
		expect(result.deleted).toContain(cutOff);
		const bytes = [...store.files.values()].reduce((n, v) => n + v.length, 0);
		expect((await rows()).sim1?.bytes).toBe(bytes);
		expect((await rows())._store?.bytes).toBe(bytes);
	});

	test("golden.shown: no golden backup saved writes _golden with none, and a golden without made_at keeps it out", async () => {
		await pollStore(t.db, settings(), { now: NOW });
		let stored = await rows();
		expect(stored._golden?.golden).toBeNull();
		expect(stored._store?.bytes).toBe(0);
		expect(Object.keys(stored)).toEqual(["_golden", "_store"]);

		golden();
		await pollStore(t.db, settings(), { now: NOW });
		stored = await rows();
		expect(stored._golden?.golden).toEqual({
			sha256: SHA,
			saved_at: "2026-12-10T08:00:00Z",
			saved_by: "fleet-admin-1",
		});
	});

	test("backup.folder-survives-rename: a renamed Site keeps its store folder; the row carries the Site's slug of today", async () => {
		const at = new Date("2026-12-12T11:00:00Z");
		await t.db.insert(siteStatus).values({
			slug: "sim2",
			payload: {
				slug: "sim2",
				serial: "SIM5070",
				hostname: "fleet-sim2.example.com",
				domain: "example.com",
				host_prefix: "fleet-",
				follows_default: true,
				online: true,
				last_seen: null,
				run: null,
				error: null,
				store_id: "sim1",
			},
			changedAt: at,
			polledAt: at,
		});
		haBackup(store.files, "sim1", {
			name: "Automatic backup 2026.12.2",
			date: "2026-12-12T02:00:00Z",
			automatic: true,
		});
		await pollStore(t.db, settings(), { now: NOW });
		expect(Object.keys(await rows())).toEqual(["_golden", "_store", "sim2"]);
	});

	test("a Site folder that vanished loses its row; the totals stay", async () => {
		haBackup(store.files, "sim1", {
			name: "Automatic backup 2026.12.2",
			date: "2026-12-12T02:00:00Z",
			automatic: true,
		});
		await pollStore(t.db, settings(), { now: NOW });
		expect(Object.keys(await rows())).toContain("sim1");
		store.files.clear();
		await pollStore(t.db, settings(), { now: NOW });
		expect(Object.keys(await rows())).toEqual(["_golden", "_store"]);
	});

	test("a failed listing or a refused login writes nothing and deletes nothing", async () => {
		await pollStore(t.db, settings(), { now: NOW });
		const before = await rows();
		haBackup(store.files, "sim1", {
			name: "Pre-Reset 2026-11-01T09:30:00Z",
			date: "2026-11-01T09:30:00+00:00",
			automatic: false,
		});
		await expect(
			pollStore(t.db, settings("wrong"), { now: new Date() }),
		).rejects.toThrow("401");
		store.failListing = 500;
		await expect(
			pollStore(t.db, settings(), { now: new Date() }),
		).rejects.toThrow("500");
		expect(await rows()).toEqual(before);
		expect(store.files.size).toBe(2);
	});

	test("a metadata read that fails fails the poll, writes nothing and deletes nothing; metadata that does not parse is skipped", async () => {
		await pollStore(t.db, settings(), { now: NOW });
		const before = await rows();
		haBackup(store.files, "sim1", {
			name: "Pre-Reset 2026-11-01T09:30:00Z",
			date: "2026-11-01T09:30:00+00:00",
			automatic: false,
		});
		store.failGets = 500;
		await expect(
			pollStore(t.db, settings(), { now: NOW, retryDelayMs: 1 }),
		).rejects.toThrow("500");
		expect(await rows()).toEqual(before);
		expect(store.files.size).toBe(2);

		store.failGets = null;
		store.files.set("sites/sim1/broken.tar", "b".repeat(3));
		store.files.set("sites/sim1/broken.metadata.json", "{not json");
		await pollStore(t.db, settings(), { now: NOW });
		expect(store.files.has("sites/sim1/broken.tar")).toBe(true);
		expect((await rows()).sim1?.bytes).toBe(3 + "{not json".length);
	});

	test("a store that answers 429 is asked again after a pause", async () => {
		haBackup(store.files, "sim1", {
			name: "Automatic backup 2026.12.2",
			date: "2026-12-12T02:00:00Z",
			automatic: true,
		});
		store.answerNext.push(429, 429);
		await pollStore(t.db, settings(), { now: NOW, retryDelayMs: 1 });
		expect((await rows()).sim1?.newestAt?.toISOString()).toBe(
			"2026-12-12T02:00:00.000Z",
		);
	});

	test("each backup's metadata is read once: later polls use what the first one read", async () => {
		for (let day = 1; day <= 3; day += 1)
			haBackup(store.files, "sim1", {
				name: "Automatic backup 2026.12.2",
				date: new Date(NOW.getTime() - day * DAY).toISOString(),
				automatic: true,
			});
		const metadata = new Map();
		const metadataGets = () =>
			store.seen.filter((line) => /^GET .*\.metadata\.json$/.test(line)).length;
		await pollStore(t.db, settings(), { now: NOW, metadata });
		expect(metadataGets()).toBe(3);
		store.seen.length = 0;
		const added = haBackup(store.files, "sim1", {
			name: "Automatic backup 2026.12.2",
			date: NOW.toISOString(),
			automatic: true,
		});
		await pollStore(t.db, settings(), { now: NOW, metadata });
		expect(store.seen).toContain(`GET /all/sites/sim1/${added}.metadata.json`);
		expect(metadataGets()).toBe(1);
		expect((await rows()).sim1?.newestAt?.toISOString()).toBe(
			NOW.toISOString(),
		);
		// A file gone from the store leaves the cache.
		store.files.clear();
		await pollStore(t.db, settings(), { now: NOW, metadata });
		expect(metadata.size).toBe(0);
	});
});
