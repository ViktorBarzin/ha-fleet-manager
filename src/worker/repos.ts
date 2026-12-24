/**
 * The fleet repos' GitHub copies and the Site repos' config exports:
 * `homelab fleet mirror --all --check --json` into repo_status, whose
 * times the web app exports for the mirror and export alerts
 * (mirror.alert-broken, config.alert-stale). Every element is checked
 * against the contract's shape first; one in any other shape is dropped.
 */
import { inArray, notInArray } from "drizzle-orm";
import { z } from "zod";

import { SLUG_RE } from "#/lib/fleet";
import { repoStatus } from "#/server/db/schema.server";
import type { Db } from "#/server/db.server";
import type { Invocation } from "./argv";

/** The Forgejo repo of a Site (infra cli/fleet.go). */
export function siteRepo(slug: string): string {
	return `ha-fleet/site-${slug}`;
}

export function mirrorCheckInvocation(bin: string): Invocation {
	return {
		argv: [bin, "fleet", "mirror", "--all", "--check", "--json"],
		stdin: null,
	};
}

/** A time as the CLI prints it (RFC 3339). */
const isoTime = z
	.string()
	.max(40)
	.refine((value) => !Number.isNaN(Date.parse(value)), "an RFC 3339 time");

const mirrorCheckRow = z.object({
	/** `<owner>/<name>` on Forgejo. */
	repo: z
		.string()
		.max(200)
		.regex(/^[a-z0-9-]+\/[A-Za-z0-9._-]+$/),
	slug: z.string().regex(SLUG_RE).nullable(),
	/** The GitHub copy's `owner/name`; null when there is none. */
	github: z
		.string()
		.max(200)
		.regex(/^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/)
		.nullable(),
	/** Forgejo's time of the newest push to GitHub, good or failed. */
	last_update: isoTime.nullable(),
	/** Forgejo answers "" after a push that worked: that is no error. */
	last_error: z
		.string()
		.nullable()
		.transform((value) => (value ? value.slice(0, 2000) : null)),
	/** Site repos: the newest commit that touched `last-export`. */
	export_at: isoTime.nullable(),
});

export type MirrorCheckRow = z.output<typeof mirrorCheckRow>;

export type MirrorCheckParse =
	| { ok: true; repos: MirrorCheckRow[]; rejected: number }
	| { ok: false; reason: string };

export function parseMirrorCheckOutput(stdout: string): MirrorCheckParse {
	let value: unknown;
	try {
		value = JSON.parse(stdout);
	} catch {
		value = null;
	}
	if (!Array.isArray(value))
		return {
			ok: false,
			reason: "mirror --check --json did not print a JSON array",
		};
	const repos: MirrorCheckRow[] = [];
	for (const item of value) {
		const parsed = mirrorCheckRow.safeParse(item);
		if (parsed.success) repos.push(parsed.data);
	}
	return { ok: true, repos, rejected: value.length - repos.length };
}

const toDate = (value: string | null) =>
	value === null ? null : new Date(value);

/**
 * Replace repo_status with one read, in one transaction. `mirror_ok_at` is
 * the newest push with no error: Forgejo moves `last_update` on a failed
 * push too, so after a failed one the row before keeps its time, and a
 * repo with no GitHub copy has none. A repo the CLI could not read at all
 * (no copy and an error) keeps its copy, last good push and export from
 * the row before, so a Forgejo hiccup restarts no alert timer; an export
 * the CLI could not read keeps the one before too. When `complete` (no
 * element dropped), repos the CLI no longer lists are deleted.
 */
export async function storeRepos(
	db: Db,
	repos: readonly MirrorCheckRow[],
	now: Date,
	complete: boolean,
): Promise<void> {
	await db.transaction(async (tx) => {
		const names = repos.map((r) => r.repo);
		const before = new Map(
			names.length === 0
				? []
				: (
						await tx
							.select()
							.from(repoStatus)
							.where(inArray(repoStatus.repo, names))
					).map((row) => [row.repo, row]),
		);
		for (const r of repos) {
			const prev = before.get(r.repo);
			const error = r.last_error || null;
			const unread = r.github === null && error !== null;
			const github = unread ? (prev?.github ?? null) : r.github;
			const mirrorOkAt =
				error !== null
					? (prev?.mirrorOkAt ?? null)
					: github === null
						? null
						: toDate(r.last_update);
			const columns = {
				slug: r.slug,
				github,
				mirrorOkAt,
				lastError: error,
				exportAt: toDate(r.export_at) ?? prev?.exportAt ?? null,
				readAt: now,
			};
			await tx
				.insert(repoStatus)
				.values({ repo: r.repo, ...columns })
				.onConflictDoUpdate({ target: repoStatus.repo, set: columns });
		}
		if (complete)
			await tx
				.delete(repoStatus)
				.where(
					names.length === 0 ? undefined : notInArray(repoStatus.repo, names),
				);
	});
}
