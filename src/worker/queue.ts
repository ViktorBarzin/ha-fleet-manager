/**
 * The Request queue (contract 5): one Request at a time, claimed with
 * `FOR UPDATE SKIP LOCKED`, so two workers during a rollout never run the
 * same one. Each change tells the open pages to refetch (realtime).
 */
import { and, asc, eq, sql } from "drizzle-orm";
import { fleetKeys } from "#/lib/query-keys";
import {
	type RequestRow,
	requests,
	siteStatus,
} from "#/server/db/schema.server";
import type { Db } from "#/server/db.server";
import { invalidate } from "./notify";

/**
 * A Reset of a Box the last status poll saw offline waits in the queue:
 * it runs once a poll sees the Box online again (reset.fleet-manager),
 * however long that takes. A Fleet admin can cancel it meanwhile.
 */
const waitsForBox = sql`${requests.kind} = 'reset' and exists (
	select 1 from ${siteStatus}
	where ${siteStatus.slug} = ${requests.slug}
	and ${siteStatus.payload}->>'online' = 'false')`;

/** The oldest queued Request that may run now, now `running`; null when none. */
export async function claimNext(db: Db): Promise<RequestRow | null> {
	return db.transaction(async (tx) => {
		const [next] = await tx
			.select({ id: requests.id })
			.from(requests)
			.where(and(eq(requests.state, "queued"), sql`not (${waitsForBox})`))
			.orderBy(asc(requests.id))
			.limit(1)
			.for("update", { skipLocked: true });
		if (!next) return null;
		const [claimed] = await tx
			.update(requests)
			.set({ state: "running", startedAt: new Date() })
			.where(eq(requests.id, next.id))
			.returning();
		await invalidate(tx, [fleetKeys.requests]);
		return claimed ?? null;
	});
}

export interface Finish {
	ok: boolean;
	output: string;
}

/** Store how the Request ended. */
export async function finishRequest(
	db: Db,
	id: number,
	finish: Finish,
): Promise<void> {
	await db.transaction(async (tx) => {
		await tx
			.update(requests)
			.set({
				state: finish.ok ? "done" : "failed",
				output: finish.output,
				finishedAt: new Date(),
			})
			.where(eq(requests.id, id));
		await invalidate(tx, [fleetKeys.requests]);
	});
}

/**
 * At start: a Request still `running` belonged to a worker that died, and
 * nobody knows how far it got. It fails; a Fleet admin reads the History
 * and asks again (every `homelab fleet` verb converges on a rerun).
 */
export async function failOrphans(db: Db): Promise<number> {
	return db.transaction(async (tx) => {
		const rows = await tx
			.update(requests)
			.set({
				state: "failed",
				output: sql`case when ${requests.output} = '' then 'worker restarted' else ${requests.output} || E'\\nworker restarted' end`,
				finishedAt: new Date(),
			})
			.where(eq(requests.state, "running"))
			.returning({ id: requests.id });
		if (rows.length > 0) await invalidate(tx, [fleetKeys.requests]);
		return rows.length;
	});
}
