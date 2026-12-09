/**
 * Tell every open page to refetch some keys, inside the caller's transaction
 * (pg_notify fires at COMMIT). The worker only publishes: it never opens the
 * LISTEN connection, so it costs no extra database connection.
 */
import { createRealtime } from "@viktorbarzin/realtime/server";
import type { SQLWrapper } from "drizzle-orm";

import { app } from "#/app.config";

const realtime = createRealtime(() => ({
	channel: app.realtimeChannel,
	createListenClient: () => {
		throw new Error("the worker does not listen");
	},
	notify: async () => {
		throw new Error("the worker publishes inside transactions only");
	},
}));

export async function invalidate(
	tx: { execute(query: SQLWrapper): Promise<unknown> },
	keys: readonly (readonly string[])[],
): Promise<void> {
	// null: every open stream. Every Fleet admin sees the same fleet.
	await realtime.publishInTx(tx, null, {
		type: "invalidate",
		keys: keys.map((key) => [...key]),
		source: null,
	});
}
