/**
 * A migrated throwaway database for one test file (TEST_DATABASE_URL), with
 * the app's own migrations, and a Drizzle handle on it.
 */
import { resolve } from "node:path";
import { migratedTestDatabase } from "@viktorbarzin/pg/testing";
import { SQL } from "bun";
import { drizzle } from "drizzle-orm/bun-sql";

import { app } from "#/app.config";
import * as schema from "#/server/db/schema.server";

export const adminUrl = process.env.TEST_DATABASE_URL;

export async function testDb(prefix: string) {
	const database = await migratedTestDatabase({
		adminUrl: adminUrl as string,
		migrationsFolder: resolve(import.meta.dir, "../../drizzle"),
		lockKey: app.migrationLockKey,
		prefix,
	});
	// A pool of 4, so concurrent claims really run side by side.
	const client = new SQL({ url: database.url, max: 4 });
	const db = drizzle({ client, schema });
	return {
		db,
		sql: database.client,
		url: database.url,
		async drop() {
			await client.close();
			await database.drop();
		},
	};
}
