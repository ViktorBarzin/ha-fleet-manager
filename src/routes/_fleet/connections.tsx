import { useMutation, useQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { CLIENT_ID_HEADER, clientId } from "@viktorbarzin/realtime/client";
import { type FormEvent, useState } from "react";

import { Badge, ErrorNote, Field, Section } from "#/components/fleet";
import { Button } from "#/components/ui/button";
import { Input } from "#/components/ui/input";
import { type SaveConnectionInput, saveConnectionInput } from "#/lib/fleet";
import { fleetKeys } from "#/lib/query-keys";
import {
	getConnections,
	moveSite,
	promoteConnection,
	saveConnection,
} from "#/server/fleet.functions";

/**
 * Connections: the Cloudflare account and zone that carry the Sites'
 * hostnames, by domain. A fleet has a current Connection and at most one
 * next one; Move takes Sites to the next one, Promote makes it current.
 */
export const Route = createFileRoute("/_fleet/connections")({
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
	const next = shown.find((c) => c.state === "next");

	return (
		<main className="flex flex-col gap-4">
			<h2 className="text-lg font-semibold">Connections</h2>
			{list.isPending ? (
				<p className="text-muted-foreground">Loading...</p>
			) : list.isError ? (
				<ErrorNote error={list.error} />
			) : shown.length === 0 ? (
				<p className="text-muted-foreground" data-testid="no-connections">
					No Connection yet. Save the first one below.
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
			<SaveConnection hasNext={Boolean(next)} />
		</main>
	);
}

type Form = Record<keyof SaveConnectionInput, string>;
const EMPTY: Form = {
	domain: "",
	host_prefix: "",
	account_id: "",
	zone_id: "",
	api_token: "",
};

function SaveConnection({ hasNext }: { hasNext: boolean }) {
	const [form, setForm] = useState<Form>(EMPTY);
	const [errors, setErrors] = useState<Partial<Record<keyof Form, string>>>({});
	const [again, setAgain] = useState<string | null>(null);
	const save = useMutation({
		mutationFn: (data: SaveConnectionInput) =>
			saveConnection({
				data: { ...data, returnTo: "/connections" },
				headers: headers(),
			}),
		onSuccess: (answer) => {
			if (answer.kind === "sign-in-again") setAgain(answer.url);
			else {
				setAgain(null);
				setForm(EMPTY);
			}
		},
	});

	function set(field: keyof Form, value: string) {
		setForm((old) => ({ ...old, [field]: value }));
		setErrors((old) => ({ ...old, [field]: undefined }));
	}

	function submit(event: FormEvent) {
		event.preventDefault();
		const parsed = saveConnectionInput.safeParse(form);
		if (!parsed.success) {
			const next: Partial<Record<keyof Form, string>> = {};
			for (const issue of parsed.error.issues) {
				const field = issue.path[0] as keyof Form;
				next[field] ??= issue.message;
			}
			setErrors(next);
			return;
		}
		save.mutate(parsed.data);
	}

	return (
		<Section
			title={hasNext ? "Replace the next Connection" : "Save a Connection"}
		>
			<p className="text-sm text-muted-foreground">
				The first Connection becomes current; a later one becomes next. The
				worker checks that the zone is in the account and that its rate-limit
				rules are free, and refuses a Connection any Site still uses. The API
				token needs Account: Cloudflare Tunnel Edit, and Zone: DNS Edit, Zone
				WAF Edit and Zone Read on this zone only. It goes to Vault and is never
				shown again. Saving needs a sign-in within the last 10 minutes.
			</p>
			<form className="grid gap-3 md:grid-cols-2" onSubmit={submit} noValidate>
				<Field id="domain" label="Domain" error={errors.domain}>
					<Input
						id="domain"
						value={form.domain}
						placeholder="example.com"
						onChange={(e) => set("domain", e.target.value)}
					/>
				</Field>
				<Field
					id="host_prefix"
					label="Host prefix"
					hint="Put before the slug, no dot; may be empty."
					error={errors.host_prefix}
				>
					<Input
						id="host_prefix"
						value={form.host_prefix}
						placeholder="fleet-"
						onChange={(e) => set("host_prefix", e.target.value)}
					/>
				</Field>
				<Field id="account_id" label="Account ID" error={errors.account_id}>
					<Input
						id="account_id"
						value={form.account_id}
						onChange={(e) => set("account_id", e.target.value.trim())}
					/>
				</Field>
				<Field id="zone_id" label="Zone ID" error={errors.zone_id}>
					<Input
						id="zone_id"
						value={form.zone_id}
						onChange={(e) => set("zone_id", e.target.value.trim())}
					/>
				</Field>
				<Field id="api_token" label="API token" error={errors.api_token}>
					<Input
						id="api_token"
						type="password"
						autoComplete="off"
						value={form.api_token}
						onChange={(e) => set("api_token", e.target.value.trim())}
					/>
				</Field>
				<div className="flex items-end">
					<Button type="submit" disabled={save.isPending}>
						Save connection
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
					Queued. The worker checks and saves it; follow it in{" "}
					<Link to="/history" className="underline">
						History
					</Link>
					.
				</output>
			) : null}
			<ErrorNote error={save.error} />
		</Section>
	);
}
