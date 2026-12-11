import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { CLIENT_ID_HEADER, clientId } from "@viktorbarzin/realtime/client";
import { useState } from "react";

import { ErrorNote, Field } from "#/components/fleet";
import { Button } from "#/components/ui/button";
import { Input } from "#/components/ui/input";
import {
	ACTIVE,
	canUse,
	domainLabel,
	initialPick,
	prefixFor,
} from "#/lib/domains";
import {
	type CloudflareDomain,
	type ConnectionView,
	USE_DOMAIN_HOST_PREFIX_RE,
	type UseDomainInput,
} from "#/lib/fleet";
import { fleetKeys } from "#/lib/query-keys";
import {
	chooseDomain,
	getConnections,
	getDomains,
	moveSite,
	promoteConnection,
} from "#/server/fleet.functions";

/**
 * Domain: which domain the Boxes are reached from. The fleet's Cloudflare
 * login sees every client's domain; a Fleet admin picks one, and Use this
 * domain makes the token, moves every Site and makes it current. The
 * account and the tunnel follow from the domain.
 */
export const Route = createFileRoute("/_fleet/connections")({
	component: DomainPage,
});

const headers = () => ({ [CLIENT_ID_HEADER]: clientId() });

function hostnames(hostPrefix: string, domain: string): string {
	return `${hostPrefix}<site>.${domain}`;
}

function Queued({ text }: { text: string }) {
	return (
		<output className="text-sm text-muted-foreground" data-testid="queued">
			{text} Follow it in{" "}
			<Link to="/history" className="underline">
				History
			</Link>
			.
		</output>
	);
}

function DomainPage() {
	const list = useQuery({
		queryKey: fleetKeys.connections,
		queryFn: () => getConnections(),
	});
	const domains = useQuery({
		queryKey: fleetKeys.domains,
		queryFn: () => getDomains(),
	});
	const current = list.data?.find((c) => c.state === "current") ?? null;
	const next = list.data?.find((c) => c.state === "next") ?? null;

	return (
		<main className="flex max-w-2xl flex-col gap-4">
			<h2 className="text-lg font-semibold">Domain</h2>
			{list.isPending ? (
				<p className="text-muted-foreground">Loading...</p>
			) : list.isError ? (
				<ErrorNote error={list.error} />
			) : current ? (
				<p data-testid="current-domain">
					Boxes are reached at{" "}
					<code className="rounded bg-muted px-1.5 py-0.5 text-sm">
						{hostnames(current.host_prefix, current.domain)}
					</code>
				</p>
			) : (
				<p className="text-muted-foreground" data-testid="current-domain">
					No domain yet.
				</p>
			)}
			{next ? <FinishSwitching next={next} /> : null}
			{list.isPending || list.isError ? null : domains.isPending ? (
				<p className="text-sm text-muted-foreground">Loading...</p>
			) : domains.isError ? (
				<ErrorNote error={domains.error} />
			) : domains.data.domains.length === 0 ? (
				<p className="text-sm text-muted-foreground" data-testid="no-domains">
					No domains yet. A client adds their domain to their Cloudflare account
					and invites Viktor's Cloudflare login as an Administrator; it shows up
					here.
				</p>
			) : (
				<PickDomain domains={domains.data.domains} current={current} />
			)}
		</main>
	);
}

/** A switch that stopped half way: move every Site to the next domain, then make it current. */
function FinishSwitching({ next }: { next: ConnectionView }) {
	const finish = useMutation({
		mutationFn: async () => {
			await moveSite({
				data: { slug: null, domain: next.domain },
				headers: headers(),
			});
			await promoteConnection({ headers: headers() });
		},
	});
	return (
		<div
			className="flex flex-col gap-2 rounded-lg border border-amber-300 p-3 dark:border-amber-800"
			data-testid="half-way"
		>
			<p className="text-sm">Switching to {next.domain} stopped half way.</p>
			<Button
				className="self-start"
				onClick={() => finish.mutate()}
				disabled={finish.isPending || finish.isSuccess}
			>
				Finish switching
			</Button>
			{finish.isSuccess ? <Queued text="Finish switching queued." /> : null}
			<ErrorNote error={finish.error} />
		</div>
	);
}

function PickDomain({
	domains,
	current,
}: {
	domains: CloudflareDomain[];
	current: ConnectionView | null;
}) {
	const queryClient = useQueryClient();
	const [pick, setPick] = useState<UseDomainInput>(() =>
		initialPick(domains, current),
	);
	const prefixOk = USE_DOMAIN_HOST_PREFIX_RE.test(pick.host_prefix);
	const use = useMutation({
		mutationFn: () => chooseDomain({ data: pick, headers: headers() }),
		// Realtime skips the tab that queued it, so refetch here.
		onSuccess: () =>
			queryClient.invalidateQueries({ queryKey: fleetKeys.requests }),
	});

	if (use.isSuccess) return <Queued text="Switch queued." />;

	return (
		<form
			className="flex flex-col gap-3"
			data-testid="pick-domain"
			onSubmit={(e) => {
				e.preventDefault();
				if (canUse(pick, domains, current)) use.mutate();
			}}
		>
			<Field id="domain" label="Domain">
				<select
					id="domain"
					value={pick.domain}
					onChange={(e) =>
						setPick({
							domain: e.target.value,
							host_prefix: prefixFor(e.target.value, current),
						})
					}
					className="h-9 w-full rounded-md border border-input bg-transparent px-3 py-1 text-base shadow-xs outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 md:text-sm"
				>
					{domains.map((zone) => (
						<option
							key={zone.domain}
							value={zone.domain}
							disabled={zone.status !== ACTIVE}
						>
							{domainLabel(zone)}
						</option>
					))}
				</select>
			</Field>
			<Field
				id="host_prefix"
				label="Host prefix"
				hint="Optional. Put before the site name, for example fleet-"
				error={prefixOk ? undefined : "letters, digits and dashes, no dot"}
			>
				<Input
					id="host_prefix"
					value={pick.host_prefix}
					aria-invalid={!prefixOk}
					onChange={(e) =>
						setPick({ ...pick, host_prefix: e.target.value.trim() })
					}
				/>
			</Field>
			<p className="text-sm" data-testid="preview">
				Boxes will be reached at{" "}
				<code className="rounded bg-muted px-1.5 py-0.5">
					{hostnames(pick.host_prefix, pick.domain)}
				</code>
			</p>
			<Button
				type="submit"
				className="self-start"
				disabled={!canUse(pick, domains, current) || use.isPending}
			>
				Use this domain
			</Button>
			<ErrorNote error={use.error} />
		</form>
	);
}
