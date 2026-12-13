/**
 * TanStack Query keys, in one place. Biome has no TanStack Query lint, so a
 * typo'd key would silently never invalidate; build every key here. The
 * worker publishes the same keys when it changes a row.
 */
export const fleetKeys = {
	sites: ["sites"] as const,
	site: (slug: string) => ["sites", slug] as const,
	/** Under the Site, so the worker's ["sites"] after each poll refetches it. */
	boxHistory: (slug: string) => ["sites", slug, "history"] as const,
	/** Under the Site, for the same reason: the Reset's steps come with each poll. */
	reset: (slug: string) => ["sites", slug, "reset"] as const,
	events: (slug: string) => ["events", slug] as const,
	requests: ["requests"] as const,
	/** Under the Requests, so every Request change and the worker's row move refetch it. */
	rename: (slug: string) => ["requests", "rename", slug] as const,
	domains: ["domains"] as const,
	profiles: ["profiles"] as const,
	/** What the worker read in the backup store; it publishes this after each read. */
	backups: ["backups"] as const,
	/** Under backups, so each store read refetches the golden backup. */
	golden: ["backups", "golden"] as const,
};
