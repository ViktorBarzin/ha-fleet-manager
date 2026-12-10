import { useMutation, useQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { CLIENT_ID_HEADER, clientId } from "@viktorbarzin/realtime/client";
import { type FormEvent, useState } from "react";
import { z } from "zod";

import { Badge, ErrorNote, Field, Section } from "#/components/fleet";
import { Button } from "#/components/ui/button";
import { Input } from "#/components/ui/input";
import {
	CLOUDFLARE_SCOPES,
	CONNECT_PATH,
	connectQuery,
} from "#/lib/cloudflare";
import {
	type SaveCloudflareAppInput,
	saveCloudflareAppInput,
} from "#/lib/fleet";
import { fleetKeys } from "#/lib/query-keys";
import {
	getCloudflareApp,
	getConnections,
	moveSite,
	promoteConnection,
	saveCloudflareApp,
} from "#/server/fleet.functions";

/**
 * Connections: the Cloudflare account and zone that carry the Sites'
 * hostnames, by domain. A fleet has a current Connection and at most one
 * next one; Move takes Sites to the next one, Promote makes it current.
 * A new one comes from Sign in with Cloudflare (Connect), which saves it,
 * moves every Site and promotes it; the Move and Promote buttons finish a
 * Connect that stopped half way.
 */
export const Route = createFileRoute("/_fleet/connections")({
	validateSearch: z.object({
		connect: z.enum(["queued"]).optional().catch(undefined),
		connect_error: z.string().max(200).optional().catch(undefined),
	}),
	component: ConnectionsPage,
});

const headers = () => ({ [CLIENT_ID_HEADER]: clientId() });

function ConnectionsPage() {
	const list = useQuery({
		queryKey: fleetKeys.connections,
		queryFn: () => getConnections(),
	});
	const [queued, setQueued] = useState<string | null>(null);
	const moveAll = useMutation({
		mutationFn: (domain: string) =>
			moveSite({ data: { slug: null, domain }, headers: headers() }),
		onSuccess: () => setQueued("Move of every Site queued."),
	});
	const promote = useMutation({
		mutationFn: () => promoteConnection({ headers: headers() }),
		onSuccess: () => setQueued("Promotion queued."),
	});
	const shown = (list.data ?? []).filter((c) => c.state !== "empty");

	return (
		<main className="flex flex-col gap-4">
			<h2 className="text-lg font-semibold">Connections</h2>
			{list.isPending ? (
				<p className="text-muted-foreground">Loading...</p>
			) : list.isError ? (
				<ErrorNote error={list.error} />
			) : shown.length === 0 ? (
				<p className="text-muted-foreground" data-testid="no-connections">
					No Connection yet. Connect the first one below.
				</p>
			) : (
				<div className="grid gap-3 md:grid-cols-2" data-testid="connections">
					{shown.map((c) => (
						<Section
							key={c.slot}
							title={c.domain}
							actions={
								<Badge kind={c.state === "current" ? "good" : "busy"}>
									{c.state}
								</Badge>
							}
						>
							<dl className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1 text-sm">
								<dt className="text-muted-foreground">Hostnames</dt>
								<dd>
									{c.host_prefix}
									{"<site>."}
									{c.domain}
								</dd>
								<dt className="text-muted-foreground">Account ID</dt>
								<dd className="break-all font-mono text-xs">{c.account_id}</dd>
								<dt className="text-muted-foreground">Zone ID</dt>
								<dd className="break-all font-mono text-xs">{c.zone_id}</dd>
							</dl>
							{c.state === "next" ? (
								<div className="flex flex-wrap gap-2">
									<Button
										variant="outline"
										size="sm"
										onClick={() => moveAll.mutate(c.domain)}
										disabled={moveAll.isPending}
									>
										Move every Site here
									</Button>
									<Button
										size="sm"
										onClick={() => promote.mutate()}
										disabled={promote.isPending}
										title="Works once no Site uses the current Connection"
									>
										Promote to current
									</Button>
								</div>
							) : null}
						</Section>
					))}
				</div>
			)}
			{queued ? (
				<output className="text-sm text-muted-foreground">
					{queued} Follow it in{" "}
					<Link to="/history" className="underline">
						History
					</Link>
					.
				</output>
			) : null}
			<ErrorNote error={moveAll.error ?? promote.error} />
			<CloudflareApp />
			<Connect />
		</main>
	);
}

const SCOPES = CLOUDFLARE_SCOPES.join(", ");

function useCloudflareApp() {
	return useQuery({
		queryKey: fleetKeys.cloudflareApp,
		queryFn: () => getCloudflareApp(),
	});
}

type AppForm = Record<keyof SaveCloudflareAppInput, string>;
const EMPTY_APP: AppForm = { client_id: "", client_secret: "" };

/** The fleet's OAuth client in the client's Cloudflare account. */
function CloudflareApp() {
	const app = useCloudflareApp();
	const [form, setForm] = useState<AppForm>(EMPTY_APP);
	const [errors, setErrors] = useState<Partial<Record<keyof AppForm, string>>>(
		{},
	);
	const [again, setAgain] = useState<string | null>(null);
	const [copied, setCopied] = useState(false);
	const save = useMutation({
		mutationFn: (data: SaveCloudflareAppInput) =>
			saveCloudflareApp({
				data: { ...data, returnTo: "/connections" },
				headers: headers(),
			}),
		onSuccess: (answer) => {
			if (answer.kind === "sign-in-again") setAgain(answer.url);
			else {
				setAgain(null);
				setForm(EMPTY_APP);
			}
		},
	});
	const callback = app.data?.callbackUrl ?? null;

	function set(field: keyof AppForm, value: string) {
		setForm((old) => ({ ...old, [field]: value }));
		setErrors((old) => ({ ...old, [field]: undefined }));
	}

	function submit(event: FormEvent) {
		event.preventDefault();
		const parsed = saveCloudflareAppInput.safeParse(form);
		if (!parsed.success) {
			const next: Partial<Record<keyof AppForm, string>> = {};
			for (const issue of parsed.error.issues) {
				const field = issue.path[0] as keyof AppForm;
				next[field] ??= issue.message;
			}
			setErrors(next);
			return;
		}
		save.mutate(parsed.data);
	}

	async function copy() {
		if (callback === null) return;
		await navigator.clipboard.writeText(callback);
		setCopied(true);
	}

	return (
		<Section title="Cloudflare app">
			<p className="text-sm text-muted-foreground">
				Do this once per client account. In the client's Cloudflare dashboard,
				open Manage Account, then OAuth clients, and create a client. Give it
				the return address below, grant type authorization code, token auth
				method client_secret_basic and these scopes: {SCOPES}. Leave it private.
				Then paste its client ID and secret here. The secret goes to Vault and
				is never shown again. Saving needs a sign-in within the last 10 minutes.
			</p>
			<dl className="grid grid-cols-[max-content_1fr] items-center gap-x-4 gap-y-2 text-sm">
				<dt className="text-muted-foreground">Return address</dt>
				<dd className="flex flex-wrap items-center gap-2">
					{app.isPending ? (
						"..."
					) : callback === null ? (
						<span className="text-destructive">
							The app's public address is not set.
						</span>
					) : (
						<>
							<code
								className="break-all rounded bg-muted px-1.5 py-0.5 text-xs"
								data-testid="callback-url"
							>
								{callback}
							</code>
							<Button variant="outline" size="xs" onClick={copy}>
								{copied ? "Copied" : "Copy"}
							</Button>
						</>
					)}
				</dd>
				<dt className="text-muted-foreground">Saved client ID</dt>
				<dd className="break-all font-mono text-xs" data-testid="client-id">
					{app.isPending ? "..." : (app.data?.clientId ?? "none yet")}
				</dd>
			</dl>
			<form className="grid gap-3 md:grid-cols-2" onSubmit={submit} noValidate>
				<Field id="client_id" label="Client ID" error={errors.client_id}>
					<Input
						id="client_id"
						autoComplete="off"
						value={form.client_id}
						onChange={(e) => set("client_id", e.target.value.trim())}
					/>
				</Field>
				<Field
					id="client_secret"
					label="Client secret"
					error={errors.client_secret}
				>
					<Input
						id="client_secret"
						type="password"
						autoComplete="off"
						value={form.client_secret}
						onChange={(e) => set("client_secret", e.target.value.trim())}
					/>
				</Field>
				<div>
					<Button type="submit" disabled={save.isPending}>
						Save app
					</Button>
				</div>
			</form>
			{again ? (
				<p className="text-sm" data-testid="sign-in-again">
					Your sign-in is older than 10 minutes.{" "}
					<a href={again} className="underline">
						Sign in again
					</a>
					, then save.
				</p>
			) : save.data?.kind === "done" ? (
				<output className="text-sm text-muted-foreground">
					Queued. The worker saves it; follow it in{" "}
					<Link to="/history" className="underline">
						History
					</Link>
					.
				</output>
			) : null}
			<ErrorNote error={app.error ?? save.error} />
		</Section>
	);
}

/** Sign in with Cloudflare as the client: the worker then saves, moves and promotes. */
function Connect() {
	const app = useCloudflareApp();
	const search = Route.useSearch();
	const [hostPrefix, setHostPrefix] = useState("");
	const [domain, setDomain] = useState("");
	const query = connectQuery.safeParse({ host_prefix: hostPrefix, domain });
	const fieldError = (name: "host_prefix" | "domain") =>
		query.success
			? undefined
			: query.error.issues.find((issue) => issue.path[0] === name)?.message;
	const blocked = app.isPending
		? "Loading..."
		: !app.data?.clientId
			? "Save the Cloudflare app first."
			: app.data.callbackUrl === null
				? "The app's public address is not set."
				: !query.success
					? "Fix the fields above first."
					: null;
	const href = `${CONNECT_PATH}?${new URLSearchParams({
		host_prefix: hostPrefix,
		...(domain ? { domain } : {}),
	})}`;

	return (
		<Section title="Connect">
			<p className="text-sm text-muted-foreground">
				Sign in to Cloudflare as the client and approve. The worker then makes
				an API token, saves the Connection, moves every Site to it and makes it
				current. Signing in needs a sign-in here within the last 10 minutes.
			</p>
			<div className="grid gap-3 md:grid-cols-2">
				<Field
					id="host_prefix"
					label="Host prefix"
					hint="Put before the slug, no dot; may be empty."
					error={fieldError("host_prefix")}
				>
					<Input
						id="host_prefix"
						value={hostPrefix}
						placeholder="fleet-"
						onChange={(e) => setHostPrefix(e.target.value.trim())}
					/>
				</Field>
				<Field
					id="domain"
					label="Domain"
					hint="Only when the account has more than one domain."
					error={fieldError("domain")}
				>
					<Input
						id="domain"
						value={domain}
						placeholder="example.com"
						onChange={(e) => setDomain(e.target.value.trim())}
					/>
				</Field>
			</div>
			<div className="flex flex-wrap items-center gap-3">
				{blocked === null ? (
					<Button asChild>
						<a href={href}>Sign in with Cloudflare</a>
					</Button>
				) : (
					<>
						<Button disabled>Sign in with Cloudflare</Button>
						<span className="text-sm text-muted-foreground">{blocked}</span>
					</>
				)}
			</div>
			{search.connect === "queued" ? (
				<output
					className="text-sm text-muted-foreground"
					data-testid="connect-queued"
				>
					Connect queued. Follow it in{" "}
					<Link to="/history" className="underline">
						History
					</Link>
					.
				</output>
			) : null}
			{search.connect_error ? (
				<p
					role="alert"
					className="text-sm text-destructive"
					data-testid="connect-error"
				>
					{search.connect_error}
				</p>
			) : null}
		</Section>
	);
}
