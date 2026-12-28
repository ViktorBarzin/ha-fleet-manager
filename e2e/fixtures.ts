import type { Browser, BrowserContextOptions, Page } from "@playwright/test";

const control = `http://127.0.0.1:${process.env.E2E_CONTROL_PORT}`;

export async function call(
	path: string,
	body: Record<string, unknown> = {},
): Promise<unknown> {
	const res = await fetch(`${control}${path}`, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify(body),
	});
	if (!res.ok)
		throw new Error(`${path} answered ${res.status}: ${await res.text()}`);
	return res.json();
}

export async function addUser(
	username: string,
	groups: string[],
): Promise<void> {
	await call("/user", { username, groups });
}

/** Errors a page logs; a server-only module in the client bundle shows up here. */
export function collectErrors(page: Page): string[] {
	const errors: string[] = [];
	page.on("pageerror", (err) => errors.push(err.message));
	page.on("console", (msg) => {
		if (msg.type() === "error") errors.push(msg.text());
	});
	return errors;
}

/** A fresh browser context signed in as `username` through the mock provider. */
export async function signedInPage(
	browser: Browser,
	username: string,
	path = "/",
	options: BrowserContextOptions = {},
): Promise<Page> {
	const context = await browser.newContext(options);
	const page = await context.newPage();
	await call("/login-as", { username });
	await page.goto(`/api/auth/start?return=${encodeURIComponent(path)}`);
	return page;
}

export interface SeedSite {
	slug: string;
	online?: boolean;
	result?: "ok" | "failed" | "unknown";
	/** The Box's own domain and prefix; unset follows the default, fleet-<slug>.example.com. */
	own?: { domain: string; host_prefix: string };
	/** What the last status poll could not read, shown in red under the slug. */
	error?: string;
	/** The disk fields of the last Run; unset is an old Box that prints none. */
	disk?: {
		secure_boot: boolean | null;
		encrypted: boolean | null;
		sealed: boolean | null;
	};
	/** The devices the Box's guard blocks; unset is a CLI from before the guard. */
	blocked?: {
		ip: string;
		mac: string;
		tier: "strict" | "general" | "scan";
		port: number | null;
		until: string;
	}[];
	/** The old slug, while the site list records the Site as renamed from it (a rename's steps 6 to 11). */
	renamed_from?: string;
	/** When the online state last changed; now when unset. */
	changedAt?: string;
}

/** One element of `homelab fleet status --json` for a seeded Site. */
function sitePayload({
	slug,
	online = true,
	result = "ok",
	own,
	error,
	disk,
	blocked,
	renamed_from,
}: SeedSite): Record<string, unknown> {
	const domain = own ?? { domain: "example.com", host_prefix: "fleet-" };
	return {
		slug,
		serial: "ABC1234",
		hostname: `${domain.host_prefix}${slug}.${domain.domain}`,
		domain: domain.domain,
		host_prefix: domain.host_prefix,
		follows_default: own === undefined,
		online,
		last_seen: new Date(Date.now() - 5 * 60_000).toISOString(),
		run: {
			result,
			rc: result === "ok" ? 0 : 2,
			finished_at: new Date(Date.now() - 20 * 60_000).toISOString(),
			release: "4f1c2d3e5a6b7c8d9e0f1a2b3c4d5e6f7a8b9c0d",
			ha_version: "2026.12.1",
			...disk,
		},
		error: error ?? null,
		...(blocked === undefined ? {} : { blocked }),
		...(renamed_from === undefined ? {} : { renamed_from }),
	};
}

/** A Site's status row, as the worker writes it after a poll. */
export async function seedSite(site: SeedSite): Promise<void> {
	await call("/site", {
		payload: sitePayload(site),
		changed_at: site.changedAt ?? null,
	});
}

/** The worker storing a complete status poll that returns these Sites; it moves a renamed Site's rows. */
export async function poll(sites: SeedSite[]): Promise<void> {
	await call("/poll", { sites: sites.map(sitePayload) });
}

/** The worker finishing every queued Request: done, or failed with this output. */
export async function finishRequests(
	state: "done" | "failed" = "done",
	output = "",
): Promise<void> {
	await call("/finish-requests", { state, output });
}

export interface SeedEvent {
	at: string;
	kind: string;
	message: string;
	clock_set: boolean;
	fields?: Record<string, string>;
	/** When the worker stored it; now when unset. */
	received_at?: string;
}

/** Box events as the worker stores them, oldest first; `history_gap` marks lost events. */
export async function seedEvents(
	slug: string,
	events: SeedEvent[],
): Promise<void> {
	await call("/box-events", { slug, events });
}

const ID = "0123456789abcdef0123456789abcdef";

/** A domain as `domain list --json` lists it. */
export function zone(domain: string, status = "active") {
	return { domain, status, account_id: ID, zone_id: ID };
}

/** The worker storing `domain list --json`: the fleet default (domain and prefix, or null) and the available domains. */
export async function seedDomains(
	fleetDefault: { domain: string; host_prefix: string } | null,
	available: ReturnType<typeof zone>[],
): Promise<void> {
	await call("/domains", {
		list: {
			default: fleetDefault && { ...fleetDefault, account_id: ID, zone_id: ID },
			available,
		},
	});
}

export interface StoredRequest {
	kind: string;
	slug: string | null;
	args: Record<string, string>;
	requested_by: string;
	state: string;
}

export async function storedRequests(): Promise<StoredRequest[]> {
	return ((await call("/requests")) as { requests: StoredRequest[] }).requests;
}

export interface StoredPhoto {
	slug: string;
	photo_type: string;
	thumb_type: string;
	photo_bytes: number;
	updated_by: string;
}

/** The rows of site_photos, without their bytes. */
export async function storedPhotos(): Promise<StoredPhoto[]> {
	return ((await call("/photos")) as { photos: StoredPhoto[] }).photos;
}

/**
 * A full-page screenshot to $E2E_SHOTS/<name>.png when E2E_SHOTS names a
 * folder (e.g. `.shots`, git-ignored, kept across runs unlike test-results).
 */
export async function shot(page: Page, name: string): Promise<void> {
	const dir = process.env.E2E_SHOTS;
	if (dir)
		await page.screenshot({ path: `${dir}/${name}.png`, fullPage: true });
}

export interface SeedBackupRow {
	/** A Site slug, `_store` or `_golden`. */
	slug: string;
	newest_at?: string;
	bytes?: number;
	quota_bytes?: number;
	golden?: Record<string, string>;
}

/** The worker's read of the backup store, as backup_status rows. */
export async function seedBackupStatus(rows: SeedBackupRow[]): Promise<void> {
	await call("/backup-status", { rows });
}

/** Opens the Settings tab's closed "Rarely needed" section (page.settings-tab). */
export async function openRarelyNeeded(page: Page): Promise<void> {
	await page.getByTestId("rarely-needed").locator("summary").click();
}

/** Picks Light, Dark or Device in the colour mode menu (the library's ModeSwitch). */
export async function pickColourMode(
	page: Page,
	mode: "Light" | "Dark" | "Device",
): Promise<void> {
	await page.getByRole("button", { name: "Colour mode" }).click();
	await page.getByRole("menuitemradio", { name: mode }).click();
	await page.keyboard.press("Escape");
}

/** The desktop sidebar (the library's AppShell). */
export function sidebar(page: Page) {
	return page.locator('[data-slot="sidebar"]');
}

/**
 * Opens the phone Menu (the sidebar as a sheet) once React has hydrated the
 * button: a tap before that is lost, and the sidebar learns it is on a phone
 * only after hydration.
 */
export async function openMenu(page: Page) {
	const button = page.getByRole("button", { name: "Menu" });
	await button.waitFor();
	await page.waitForFunction(() => {
		const trigger = document.querySelector('[data-sidebar="trigger"]');
		return (
			trigger !== null &&
			Object.keys(trigger).some((key) => key.startsWith("__reactProps"))
		);
	});
	await button.click();
	const menu = page.getByRole("dialog");
	await menu.waitFor();
	return menu;
}
