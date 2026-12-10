/**
 * The Request queue (contract 5): one Request at a time, claimed with
 * `FOR UPDATE SKIP LOCKED`, so two workers during a rollout never run the
 * same one. Each change tells the open pages to refetch (realtime).
 */
import { asc, eq, sql } from "drizzle-orm";
import { SECRET_ARGS } from "#/lib/fleet";
import { fleetKeys } from "#/lib/query-keys";
import { type RequestRow, requests } from "#/server/db/schema.server";
import type { Db } from "#/server/db.server";
import { invalidate } from "./notify";

/** The oldest queued Request, now `running`; null when none is queued. */
export async function claimNext(db: Db): Promise<RequestRow | null> {
	return db.transaction(async (tx) => {
		const [next] = await tx
			.select({ id: requests.id })
			.from(requests)
			.where(eq(requests.state, "queued"))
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

/** The Request's args without SECRET_ARGS: a Request that ended keeps none. */
const withoutSecrets = sql`${requests.args} - ${`{${SECRET_ARGS.join(",")}}`}::text[]`;

/** Store how the Request ended, and erase its secrets either way. */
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
				args: withoutSecrets,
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
				args: withoutSecrets,
			})
			.where(eq(requests.state, "running"))
			.returning({ id: requests.id });
		if (rows.length > 0) await invalidate(tx, [fleetKeys.requests]);
		return rows.length;
	});
}
