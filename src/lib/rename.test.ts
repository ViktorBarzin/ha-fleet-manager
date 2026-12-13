import { describe, expect, test } from "bun:test";

import {
	earlierAttempts,
	openAttempts,
	type RenameRecord,
	renameChangedNothing,
	renamePair,
	renameSlugRefusal,
	renameStopReason,
	unfinishedRenames,
} from "./rename";

describe("renameSlugRefusal", () => {
	test("rename.slug-rules: a slug that breaks the slug rules is refused and the rule named", () => {
		for (const to of ["Bad_Name", "-site", "a", "x".repeat(32), "site b"])
			expect(renameSlugRefusal("site-a", to)).toBe(
				"The new slug takes 2 to 31 characters: a-z, 0-9 and -, starting with a letter or digit.",
			);
		expect(renameSlugRefusal("site-a", "")).toBe("Type the new slug.");
	});

	test("rename.slug-free: the current slug is refused, a good new one passes", () => {
		expect(renameSlugRefusal("site-a", "site-a")).toBe(
			"site-a is the Site's current slug.",
		);
		expect(renameSlugRefusal("site-a", "site-b")).toBeNull();
		expect(renameSlugRefusal("site-a", "x".repeat(31))).toBeNull();
	});
});

describe("renamePair", () => {
	test("rename.history: the old slug is args.from once the rows moved, else the slug", () => {
		expect(
			renamePair({ kind: "rename", slug: "site-a", args: { to: "site-b" } }),
		).toEqual({ from: "site-a", to: "site-b" });
		expect(
			renamePair({
				kind: "rename",
				slug: "site-b",
				args: { to: "site-b", from: "site-a" },
			}),
		).toEqual({ from: "site-a", to: "site-b" });
		expect(renamePair({ kind: "run", slug: "site-a", args: {} })).toBeNull();
		expect(renamePair({ kind: "rename", slug: "site-a", args: {} })).toBeNull();
	});
});

function record(
	id: number,
	state: string,
	output = "",
	from = "site-a",
	to = "site-b",
): RenameRecord {
	return { id, state, output, from, to, moved: false };
}

const STEP7 =
	"site-a: failed at step 7 (apply): exit 1\nrun the same command again to finish";

describe("unfinishedRenames", () => {
	test("rename.resume: a failed rename is unfinished until a later done rename of the same pair", () => {
		expect(unfinishedRenames([record(1, "failed", STEP7)])).toEqual([
			record(1, "failed", STEP7),
		]);
		expect(
			unfinishedRenames([record(1, "failed", STEP7), record(2, "done")]),
		).toEqual([]);
		// A done rename of another pair, or an older one, finishes nothing.
		expect(
			unfinishedRenames([
				record(1, "done"),
				record(2, "failed", STEP7),
				record(3, "done", "", "site-c", "site-d"),
			]).map((r) => r.id),
		).toEqual([2]);
	});

	test("rename.resume: a rename that stopped before changing anything is not unfinished", () => {
		const nothing = [
			"refused: the slug site-b is in use by a planned Site.",
			"not run: no Vault token: 403",
			"site-a: failed at step 1 (box): the Box could not be reached\nrun the same command again to finish",
		];
		for (const output of nothing)
			expect(renameChangedNothing(output)).toBe(true);
		expect(
			unfinishedRenames(nothing.map((o, i) => record(i + 1, "failed", o))),
		).toEqual([]);
		// A stopped worker or a timeout may have changed something.
		expect(renameChangedNothing("worker restarted")).toBe(false);
		expect(renameChangedNothing(`${STEP7}\nexit code 1`)).toBe(false);
		expect(
			renameChangedNothing("step 3 output\ntimed out after 20 minutes"),
		).toBe(false);
	});

	test("rename.single-tunnel, rename.resume: the CLI's own refusals changed nothing and leave nothing unfinished", () => {
		const refusals = [
			`${TUNNELS}\nexit code 1`,
			"homelab: cannot rename site-a to site-b: site site-b is already in the site list; pick a slug no Site uses; nothing changed\nexit code 1",
			// check() reads Vault before it refuses or starts a step.
			"homelab: reading secret/ha-fleet/_sites: permission denied\nexit code 1",
		];
		for (const output of refusals)
			expect(renameChangedNothing(output)).toBe(true);
		expect(
			unfinishedRenames(refusals.map((o, i) => record(i + 1, "failed", o))),
		).toEqual([]);
	});
});

const THROUGH =
	"homelab: cannot rename site-a to site-b: site site-b is already in the site list and the list does not record it as renamed from site-a; pick a slug no Site uses; nothing changed\nexit code 1";
const STEP1 =
	"site-a: failed at step 1 (find the Box): the Box could not be reached\nrun the same command again to finish\nexit code 1";

describe("finishing a rename", () => {
	test("rename.resume: a Finish rename that changed nothing leaves the rename it retried unfinished", () => {
		expect(
			unfinishedRenames([
				record(1, "failed", STEP7),
				record(2, "failed", STEP1),
				record(3, "failed", "not run: the infra checkout could not be updated"),
			]).map((r) => r.id),
		).toEqual([1]);
	});

	test("rename.resume: a Finish rename the CLI found already through ends the rename it retried", () => {
		expect(
			unfinishedRenames([
				record(1, "failed", STEP7),
				record(2, "failed", THROUGH),
			]),
		).toEqual([]);
		// The same refusal of another pair ends nothing.
		expect(
			unfinishedRenames([
				record(1, "failed", STEP7),
				record(2, "failed", THROUGH, "site-c", "site-b"),
			]).map((r) => r.id),
		).toEqual([1]);
	});

	test("rename.history: a Finish rename continues the attempts of its pair since the last done one", () => {
		const records = [
			record(1, "done"),
			record(2, "failed", STEP7),
			record(3, "failed", STEP1),
			record(4, "failed", STEP7, "site-c", "site-d"),
			record(5, "done"),
			record(6, "done"),
		];
		const ids = (id: number) =>
			earlierAttempts(records, records[id - 1] as RenameRecord).map(
				(r) => r.id,
			);
		expect(ids(2)).toEqual([]);
		expect(ids(3)).toEqual([2]);
		expect(ids(5)).toEqual([2, 3]);
		// A rename of the pair after a done one starts afresh.
		expect(ids(6)).toEqual([]);
	});
});

describe("openAttempts", () => {
	test("rename.history-kept: a pair's attempts since the last one that ended them, and whether the newest ended them", () => {
		const pair = { from: "site-a", to: "site-b" };
		expect(openAttempts([], pair)).toEqual({ attempts: [], ended: false });
		const records = [
			record(1, "failed", STEP7),
			record(2, "done"),
			record(3, "failed", STEP7),
			record(4, "failed", STEP7, "site-c", "site-d"),
			record(5, "failed", STEP1),
		];
		const open = openAttempts(records, pair);
		expect([open.attempts.map((r) => r.id), open.ended]).toEqual([
			[3, 5],
			false,
		]);
		expect(openAttempts(records.slice(0, 2), pair)).toEqual({
			attempts: [],
			ended: true,
		});
		expect(
			openAttempts(
				[record(1, "failed", STEP7), record(2, "failed", THROUGH)],
				pair,
			),
		).toEqual({ attempts: [], ended: true });
	});
});

const TUNNELS =
	"homelab: cannot rename site-a to site-b: the Site has 2 tunnels, so a domain move is unfinished; finish it by running the same homelab fleet domain command again; nothing changed";

test("rename.reports-step: a failed rename's reason is the step it stopped at, the refusal, or the last line", () => {
	expect(renameStopReason(`progress\n${STEP7}\nexit code 1`)).toBe(
		"site-a: failed at step 7 (apply): exit 1",
	);
	expect(renameStopReason(`${TUNNELS}\nexit code 1`)).toBe(
		"cannot rename site-a to site-b: the Site has 2 tunnels, so a domain move is unfinished; finish it by running the same homelab fleet domain command again; nothing changed",
	);
	expect(
		renameStopReason("refused: The slug site-b is in use by a planned Site."),
	).toBe("The slug site-b is in use by a planned Site.");
	expect(renameStopReason("not run: no Vault token")).toBe(
		"not run: no Vault token",
	);
	expect(renameStopReason("step 3 output\nworker restarted")).toBe(
		"worker restarted",
	);
	expect(renameStopReason("")).toBeNull();
});
