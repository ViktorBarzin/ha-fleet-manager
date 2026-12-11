import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { CLIENT_ID_HEADER, clientId } from "@viktorbarzin/realtime/client";
import { useState } from "react";

import { DefaultDomainFields } from "#/components/domain-picker";
import { ErrorNote, Queued } from "#/components/fleet";
import { Button } from "#/components/ui/button";
import {
	canSetDefault,
	hostname,
	initialDefaultPick,
	SITE_PLACEHOLDER,
} from "#/lib/domains";
import type { CloudflareDomain, DomainChoice } from "#/lib/fleet";
import { fleetKeys } from "#/lib/query-keys";
import { getDomains, setDefaultDomain } from "#/server/fleet.functions";

/**
 * The fleet default: the domain and host prefix of every Box that has no
 * domain of its own. The fleet's Cloudflare key sees every client's domain;
 * a Fleet admin picks an active one here. A Box page gives one Box its own.
 */
export const Route = createFileRoute("/_fleet/connections")({
	component: DefaultDomainPage,
});

function DefaultDomainPage() {
	const domains = useQuery({
		queryKey: fleetKeys.domains,
		queryFn: () => getDomains(),
	});
	const list = domains.data ?? null;
	const fleetDefault = list?.default ?? null;

	return (
		<main className="flex max-w-2xl flex-col gap-4">
			<h2 className="text-lg font-semibold">Fleet default domain</h2>
			<p className="text-sm text-muted-foreground">
				Every Box follows the fleet default, unless its own page gives it a
				domain of its own.
			</p>
			{domains.isPending ? (
				<p className="text-muted-foreground">Loading...</p>
			) : domains.isError ? (
				<ErrorNote error={domains.error} />
			) : list === null ? (
				<p className="text-sm text-muted-foreground" data-testid="not-loaded">
					The domain list is not loaded yet. The worker reads it from Cloudflare
					within 10 minutes.
				</p>
			) : (
				<>
					{fleetDefault ? (
						<p data-testid="current-default">
							Boxes that follow the default are reached at{" "}
							<code className="rounded bg-muted px-1.5 py-0.5 text-sm">
								{hostname(fleetDefault, SITE_PLACEHOLDER)}
							</code>
						</p>
					) : (
						<p className="text-muted-foreground" data-testid="current-default">
							No fleet default yet.
						</p>
					)}
					{list.available.length === 0 ? (
						<p
							className="text-sm text-muted-foreground"
							data-testid="no-domains"
						>
							No domains yet. A client adds their domain to their Cloudflare
							account and invites Viktor's Cloudflare login as an Administrator;
							it shows up here.
						</p>
					) : (
						<PickDefault
							available={list.available}
							fleetDefault={fleetDefault}
						/>
					)}
				</>
			)}
		</main>
	);
}

function PickDefault({
	available,
	fleetDefault,
}: {
	available: CloudflareDomain[];
	fleetDefault: DomainChoice | null;
}) {
	const queryClient = useQueryClient();
	const [pick, setPick] = useState<DomainChoice>(() =>
		initialDefaultPick(available, fleetDefault),
	);
	const allowed = canSetDefault(pick, available, fleetDefault);
	const set = useMutation({
		mutationFn: () =>
			setDefaultDomain({
				data: pick,
				headers: { [CLIENT_ID_HEADER]: clientId() },
			}),
		// Realtime skips the tab that queued it, so refetch here.
		onSuccess: () =>
			queryClient.invalidateQueries({ queryKey: fleetKeys.requests }),
	});

	if (set.isSuccess) return <Queued text="Fleet default change queued." />;

	return (
		<form
			className="flex flex-col gap-3"
			data-testid="pick-default"
			onSubmit={(e) => {
				e.preventDefault();
				if (allowed) set.mutate();
			}}
		>
			<DefaultDomainFields
				value={pick}
				onChange={setPick}
				available={available}
				fleetDefault={fleetDefault}
			/>
			<p className="text-sm text-muted-foreground">
				Boxes that follow the default move to the new address. Boxes with their
				own domain stay where they are.
			</p>
			<Button
				type="submit"
				className="self-start"
				disabled={!allowed || set.isPending}
			>
				Set fleet default
			</Button>
			<ErrorNote error={set.error} />
		</form>
	);
}
