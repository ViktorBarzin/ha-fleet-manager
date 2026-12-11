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
}

/** A Site's status row, as the worker writes it after a poll. */
export async function seedSite({
	slug,
	online = true,
	result = "ok",
}: SeedSite): Promise<void> {
	await call("/site", {
		payload: {
			slug,
			serial: "ABC1234",
			hostname: `fleet-${slug}.example.com`,
			connection: "example.com",
			online,
			last_seen: new Date(Date.now() - 5 * 60_000).toISOString(),
			run: {
				result,
				rc: result === "ok" ? 0 : 2,
				finished_at: new Date(Date.now() - 20 * 60_000).toISOString(),
				release: "4f1c2d3e5a6b7c8d9e0f1a2b3c4d5e6f7a8b9c0d",
				ha_version: "2026.12.1",
			},
			error: null,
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

/**
 * A full-page screenshot to $E2E_SHOTS/<name>.png when E2E_SHOTS names a
 * folder (e.g. `.shots`, git-ignored, kept across runs unlike test-results).
 */
export async function shot(page: Page, name: string): Promise<void> {
	const dir = process.env.E2E_SHOTS;
	if (dir)
		await page.screenshot({ path: `${dir}/${name}.png`, fullPage: true });
}
