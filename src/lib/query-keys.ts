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
	events: (slug: string) => ["events", slug] as const,
	requests: ["requests"] as const,
	domains: ["domains"] as const,
	profiles: ["profiles"] as const,
};
