/**
 * A WebDAV store for tests, in the shape rclone serve webdav answers with
 * `--baseurl /all`: Basic auth for `admin`, PROPFIND Depth 1 with hrefs
 * that carry the prefix and are percent-encoded, GET, PUT and DELETE.
 */
export interface FakeWebdav {
	url: string;
	/** Bucket key (e.g. `sites/sim1/x.tar`) to body. */
	files: Map<string, string>;
	/** Bucket key to its last-modified time; 2026-12-12 02:00 UTC when unset. */
	modified: Map<string, Date>;
	/** Every request as `METHOD /path`, decoded. */
	seen: string[];
	/** Answer every PROPFIND with this status instead, when set. */
	failListing: number | null;
	/** Answer every GET with this status instead, when set. */
	failGets: number | null;
	/** Answer the next requests with these statuses, one each, e.g. 429. */
	answerNext: number[];
	stop(): void;
}

export const FAKE_ADMIN_PASSWORD = "admin-password-for-tests";

/** Escape a path the way Go's url.URL.EscapedPath does for these names: spaces and % only. */
function escapePath(path: string): string {
	return path
		.split("/")
		.map((part) => part.replaceAll("%", "%25").replaceAll(" ", "%20"))
		.join("/");
}

const DEFAULT_MODIFIED = new Date("2026-12-12T02:00:00Z");

function multistatus(
	entries: { href: string; size: number | null; modified?: Date }[],
) {
	const responses = entries.map(
		(entry) =>
			`<D:response><D:href>${escapePath(entry.href)}</D:href><D:propstat><D:prop>${
				entry.size === null
					? '<D:resourcetype><D:collection xmlns:D="DAV:"/></D:resourcetype>'
					: `<D:resourcetype></D:resourcetype><D:getcontentlength>${entry.size}</D:getcontentlength>`
			}<D:getlastmodified>${(entry.modified ?? DEFAULT_MODIFIED).toUTCString()}</D:getlastmodified></D:prop><D:status>HTTP/1.1 200 OK</D:status></D:propstat></D:response>`,
	);
	return `<?xml version="1.0" encoding="UTF-8"?><D:multistatus xmlns:D="DAV:">${responses.join("")}</D:multistatus>`;
}

export function startFakeWebdav(): FakeWebdav {
	const files = new Map<string, string>();
	const modified = new Map<string, Date>();
	const seen: string[] = [];
	const state: { failListing: number | null; failGets: number | null } = {
		failListing: null,
		failGets: null,
	};
	const answerNext: number[] = [];
	const auth = `Basic ${btoa(`admin:${FAKE_ADMIN_PASSWORD}`)}`;
	const server = Bun.serve({
		hostname: "127.0.0.1",
		port: 0,
		fetch(request) {
			const raw = new URL(request.url).pathname;
			const path = decodeURIComponent(raw);
			seen.push(`${request.method} ${path}`);
			const next = answerNext.shift();
			if (next !== undefined) return new Response("", { status: next });
			if (request.headers.get("authorization") !== auth)
				return new Response("", { status: 401 });
			if (!path.startsWith("/all/")) return new Response("", { status: 404 });
			const key = path.slice("/all/".length);
			if (request.method === "PROPFIND") {
				if (state.failListing !== null)
					return new Response("", { status: state.failListing });
				const folder = key === "" || key.endsWith("/") ? key : `${key}/`;
				const under = [...files.keys()].filter((k) => k.startsWith(folder));
				if (under.length === 0) return new Response("", { status: 404 });
				const children = new Map<string, number | null>();
				for (const k of under) {
					const rest = k.slice(folder.length);
					const slash = rest.indexOf("/");
					if (slash === -1) children.set(rest, files.get(k)?.length ?? 0);
					else children.set(rest.slice(0, slash), null);
				}
				return new Response(
					multistatus([
						{ href: `/all/${folder}`, size: null },
						...[...children].map(([name, size]) => ({
							href: `/all/${folder}${name}${size === null ? "/" : ""}`,
							size,
							modified: modified.get(`${folder}${name}`),
						})),
					]),
					{
						status: 207,
						headers: { "content-type": "text/xml; charset=utf-8" },
					},
				);
			}
			if (request.method === "GET") {
				if (state.failGets !== null)
					return new Response("", { status: state.failGets });
				const body = files.get(key);
				return body === undefined
					? new Response("", { status: 404 })
					: new Response(body);
			}
			if (request.method === "DELETE") {
				if (!files.delete(key)) return new Response("", { status: 404 });
				return new Response(null, { status: 204 });
			}
			return new Response("", { status: 405 });
		},
	});
	return {
		url: `http://127.0.0.1:${server.port}`,
		files,
		modified,
		seen,
		get failListing() {
			return state.failListing;
		},
		set failListing(value) {
			state.failListing = value;
		},
		get failGets() {
			return state.failGets;
		},
		set failGets(value) {
			state.failGets = value;
		},
		answerNext,
		stop: () => server.stop(true),
	};
}

/** The two files Home Assistant's webdav agent writes for one backup (webdav/backup.py). */
export function haBackup(
	files: Map<string, string>,
	slug: string,
	backup: {
		name: string;
		date: string;
		automatic: boolean;
		instance?: string;
		size?: number;
	},
): string {
	const d = new Date(backup.date);
	const pad = (n: number, w = 2) => String(n).padStart(w, "0");
	const stamp = `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}.${pad(d.getUTCMinutes())} ${pad(d.getUTCSeconds())}000000`;
	const base = `${backup.name} ${stamp}`.split(/\s+/).join("_");
	const size = backup.size ?? 100;
	files.set(`sites/${slug}/${base}.tar`, "x".repeat(size));
	files.set(
		`sites/${slug}/${base}.metadata.json`,
		JSON.stringify({
			addons: [],
			backup_id: base.slice(0, 8),
			date: backup.date,
			database_included: true,
			extra_metadata: {
				instance_id: backup.instance ?? "instance-a",
				with_automatic_settings: backup.automatic,
			},
			folders: [],
			homeassistant_included: true,
			homeassistant_version: "2026.12.2",
			name: backup.name,
			protected: true,
			size,
		}),
	);
	return base;
}
