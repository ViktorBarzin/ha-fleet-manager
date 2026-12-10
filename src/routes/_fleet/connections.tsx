import { useMutation, useQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { CLIENT_ID_HEADER, clientId } from "@viktorbarzin/realtime/client";
import { useState } from "react";
import { z } from "zod";

import { Badge, ErrorNote, Field, Section } from "#/components/fleet";
import { Button } from "#/components/ui/button";
import { Input } from "#/components/ui/input";
import { connectPath, connectQuery, NO_APP } from "#/lib/cloudflare";
import { fleetKeys } from "#/lib/query-keys";
import {
	getCloudflareApp,
	getConnections,
	moveSite,
	promoteConnection,
} from "#/server/fleet.functions";

/**
 * Connections: the Cloudflare account and zone that carry the Sites'
 * hostnames, by domain. A fleet has a current Connection and at most one
 * next one; Move takes Sites to the next one, Promote makes it current.
 * A new one comes from Sign in with Cloudflare (Connect): the Fleet admin,
 * invited into the client's account, signs in as themselves, and the
 * worker saves the Connection, moves every Site and promotes it. The Move
 * and Promote buttons finish a Connect that stopped half way.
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

function useCloudflareApp() {
	return useQuery({
		queryKey: fleetKeys.cloudflareApp,
		queryFn: () => getCloudflareApp(),
	});
}

/** The fleet's one OAuth app, in our own Cloudflare account; infra owns it. */
function CloudflareApp() {
	const app = useCloudflareApp();
	return (
		<Section title="Cloudflare app">
			<p className="text-sm text-muted-foreground">
				One app for the whole fleet, in our own Cloudflare account. Infra sets
				it up in stacks/cloudflared.
			</p>
			<dl className="grid grid-cols-[max-content_1fr] items-center gap-x-4 gap-y-2 text-sm">
				<dt className="text-muted-foreground">Client ID</dt>
				<dd className="break-all font-mono text-xs" data-testid="client-id">
					{app.isPending ? "..." : (app.data?.clientId ?? "not set up yet")}
				</dd>
				<dt className="text-muted-foreground">Return address</dt>
				<dd className="break-all font-mono text-xs" data-testid="callback-url">
					{app.isPending
						? "..."
						: (app.data?.callbackUrl ?? "The app's public address is not set.")}
				</dd>
			</dl>
			<ErrorNote error={app.error} />
		</Section>
	);
}

/** Sign in with Cloudflare as yourself, a member of the client's account. */
function Connect() {
	const app = useCloudflareApp();
	const search = Route.useSearch();
	const [hostPrefix, setHostPrefix] = useState("");
	const [domain, setDomain] = useState("");
	const [copied, setCopied] = useState(false);
	const query = connectQuery.safeParse({ host_prefix: hostPrefix, domain });
	const fieldError = (name: "host_prefix" | "domain") =>
		query.success
			? undefined
			: query.error.issues.find((issue) => issue.path[0] === name)?.message;
	const blocked = app.isPending
		? "Loading..."
		: !app.data?.clientId
			? NO_APP
			: app.data.callbackUrl === null
				? "The app's public address is not set."
				: !query.success
					? "Fix the fields above first."
					: null;
	const href = query.success ? connectPath(query.data) : null;
	const callback = app.data?.callbackUrl ?? null;
	const link =
		href !== null && callback !== null ? new URL(href, callback).href : null;

	async function copy() {
		if (link === null) return;
		await navigator.clipboard.writeText(link);
		setCopied(true);
	}

	return (
		<Section title="Connect">
			<div className="flex flex-col gap-2 text-sm">
				<p className="font-medium">The client does this:</p>
				<ol className="list-decimal space-y-1 pl-5 text-muted-foreground">
					<li>Create a free Cloudflare account.</li>
					<li>
						Buy the domain in it with Cloudflare Registrar, or add a domain they
						own and switch its nameservers to Cloudflare.
					</li>
					<li>
						Under Manage Account &gt; Members, invite your Cloudflare login as
						an Administrator.
					</li>
				</ol>
				<p className="font-medium">Then you:</p>
				<ol
					start={4}
					className="list-decimal space-y-1 pl-5 text-muted-foreground"
				>
					<li>Accept the invite.</li>
					<li>
						Click Sign in with Cloudflare, sign in as yourself, pick the
						client's account and approve.
					</li>
				</ol>
				<p className="text-muted-foreground">
					The worker then makes an API token, saves the Connection, moves every
					Site to it and makes it current. If you signed in here more than 10
					minutes ago, you sign in again first, then go straight on.
				</p>
			</div>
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
						onChange={(e) => {
							setHostPrefix(e.target.value.trim());
							setCopied(false);
						}}
					/>
				</Field>
				<Field
					id="domain"
					label="Domain"
					hint="Needed when the sign-in can see more than one domain, for example when you also approve our own account."
					error={fieldError("domain")}
				>
					<Input
						id="domain"
						value={domain}
						placeholder="example.com"
						onChange={(e) => {
							setDomain(e.target.value.trim());
							setCopied(false);
						}}
					/>
				</Field>
			</div>
			<div className="flex flex-wrap items-center gap-3">
				{blocked === null && href !== null ? (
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
			{link !== null ? (
				<div className="flex flex-col gap-1 text-sm">
					<span className="text-muted-foreground">
						The same sign-in as a link, to send or bookmark:
					</span>
					<div className="flex flex-wrap items-center gap-2">
						<code
							className="break-all rounded bg-muted px-1.5 py-0.5 text-xs"
							data-testid="connect-link"
						>
							{link}
						</code>
						<Button variant="outline" size="xs" onClick={copy}>
							{copied ? "Copied" : "Copy"}
						</Button>
					</div>
				</div>
			) : null}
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
