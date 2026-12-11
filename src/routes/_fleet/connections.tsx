import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { CLIENT_ID_HEADER, clientId } from "@viktorbarzin/realtime/client";
import { type ReactNode, useState } from "react";
import { z } from "zod";

import { ErrorNote, Field } from "#/components/fleet";
import { Button } from "#/components/ui/button";
import { Input } from "#/components/ui/input";
import { CONNECT_PATH } from "#/lib/cloudflare";
import { CONNECT_HOST_PREFIX_RE, type ConnectionView } from "#/lib/fleet";
import { fleetKeys } from "#/lib/query-keys";
import {
	chooseDomain,
	getConnections,
	getMyDomainChoice,
	moveSite,
	promoteConnection,
} from "#/server/fleet.functions";

/**
 * Domain: which domain the Boxes are reached from. Change domain signs in
 * with Cloudflare as the Fleet admin; the worker lists the domains that
 * sign-in sees, and Use this domain makes the token, moves every Site and
 * makes it current. The account and the tunnel follow from the domain.
 */
export const Route = createFileRoute("/_fleet/connections")({
	validateSearch: z.object({
		connect_error: z.string().max(200).optional().catch(undefined),
	}),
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
			<ChangeDomain current={current} />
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

function ChangeDomainButton() {
	return (
		<Button asChild variant="outline" className="self-start">
			<a href={CONNECT_PATH}>Change domain</a>
		</Button>
	);
}

function ChangeDomain({ current }: { current: ConnectionView | null }) {
	const search = Route.useSearch();
	const choice = useQuery({
		queryKey: fleetKeys.domainChoice,
		queryFn: () => getMyDomainChoice(),
	});
	const [switched, setSwitched] = useState(false);

	let body: ReactNode;
	if (switched)
		body = (
			<>
				<Queued text="Switch queued." />
				<ChangeDomainButton />
			</>
		);
	else if (choice.isPending)
		body = <p className="text-sm text-muted-foreground">Loading...</p>;
	else if (choice.isError) body = <ErrorNote error={choice.error} />;
	else if (choice.data.state === "reading")
		body = (
			<p className="text-sm text-muted-foreground" data-testid="reading">
				Reading the domains your Cloudflare login can see...
			</p>
		);
	else if (choice.data.state === "ready")
		body = (
			<PickDomain
				domains={choice.data.domains}
				current={current}
				onQueued={() => setSwitched(true)}
			/>
		);
	else
		body = (
			<>
				{choice.data.state === "failed" ? (
					<p
						role="alert"
						className="text-sm text-destructive"
						data-testid="choice-failed"
					>
						{choice.data.reason}
					</p>
				) : null}
				<ChangeDomainButton />
			</>
		);

	return (
		<div className="flex flex-col gap-3">
			{body}
			{search.connect_error ? (
				<p
					role="alert"
					className="text-sm text-destructive"
					data-testid="connect-error"
				>
					{search.connect_error}
				</p>
			) : null}
		</div>
	);
}

function PickDomain({
	domains,
	current,
	onQueued,
}: {
	domains: string[];
	current: ConnectionView | null;
	onQueued: () => void;
}) {
	const queryClient = useQueryClient();
	const [domain, setDomain] = useState(
		current && domains.includes(current.domain)
			? current.domain
			: (domains[0] ?? ""),
	);
	const [hostPrefix, setHostPrefix] = useState("");
	const prefixOk = CONNECT_HOST_PREFIX_RE.test(hostPrefix);
	const use = useMutation({
		mutationFn: () =>
			chooseDomain({
				data: { domain, host_prefix: hostPrefix },
				headers: headers(),
			}),
		onSuccess: async () => {
			// Realtime skips the tab that queued it, so refetch here.
			await queryClient.invalidateQueries({
				queryKey: fleetKeys.domainChoice,
			});
			onQueued();
		},
	});

	return (
		<form
			className="flex flex-col gap-3"
			data-testid="pick-domain"
			onSubmit={(e) => {
				e.preventDefault();
				if (prefixOk) use.mutate();
			}}
		>
			<Field id="domain" label="Domain">
				<select
					id="domain"
					value={domain}
					onChange={(e) => setDomain(e.target.value)}
					className="h-9 w-full rounded-md border border-input bg-transparent px-3 py-1 text-base shadow-xs outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 md:text-sm"
				>
					{domains.map((name) => (
						<option key={name} value={name}>
							{name}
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
					value={hostPrefix}
					aria-invalid={!prefixOk}
					onChange={(e) => setHostPrefix(e.target.value.trim())}
				/>
			</Field>
			<p className="text-sm" data-testid="preview">
				Boxes will be reached at{" "}
				<code className="rounded bg-muted px-1.5 py-0.5">
					{hostnames(hostPrefix, domain)}
				</code>
			</p>
			<Button
				type="submit"
				className="self-start"
				disabled={!prefixOk || use.isPending}
			>
				Use this domain
			</Button>
			<ErrorNote error={use.error} />
		</form>
	);
}
