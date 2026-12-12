/**
 * The Box page's guard and history sections: the devices the Box's guard
 * blocks now, the addresses exempt from it, and the Box's own history
 * (power cuts, moved cables, restarts, blocks). Client safe.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CLIENT_ID_HEADER, clientId } from "@viktorbarzin/realtime/client";

import { Badge, ErrorNote, Section, When } from "#/components/fleet";
import { Button } from "#/components/ui/button";
import { type BlockedDevice, eventDetail, HISTORY_GAP_KIND } from "#/lib/fleet";
import {
	blockReason,
	type ExemptAction,
	type ExemptEntry,
	exemptAddressOf,
} from "#/lib/guard";
import { fleetKeys } from "#/lib/query-keys";
import { exemptDevice, getBoxHistory } from "#/server/fleet.functions";
import type { BoxEventView, BoxHistoryView } from "#/server/fleet.server";

const headers = () => ({ [CLIENT_ID_HEADER]: clientId() });

/** "12 Dec 2026, 08:37" in this browser's time zone. */
function clockTime(iso: string): string {
	return new Date(iso).toLocaleString(undefined, {
		dateStyle: "medium",
		timeStyle: "short",
	});
}

export function BoxGuardAndHistory({ slug }: { slug: string }) {
	const history = useQuery({
		queryKey: fleetKeys.boxHistory(slug),
		queryFn: () => getBoxHistory({ data: { slug } }),
		// Exempt Requests finish in the worker; see them move.
		refetchInterval: 15_000,
	});
	if (history.isPending)
		return (
			<Section title="Blocked devices">
				<p className="text-sm text-muted-foreground">Loading...</p>
			</Section>
		);
	if (history.isError)
		return (
			<Section title="Blocked devices">
				<ErrorNote error={history.error} />
			</Section>
		);
	return (
		<>
			<Blocked slug={slug} view={history.data} />
			<History events={history.data.events} polledAt={history.data.polledAt} />
		</>
	);
}

function useExempt(slug: string) {
	const queryClient = useQueryClient();
	return useMutation({
		mutationFn: ({
			address,
			action,
		}: {
			address: string;
			action: ExemptAction;
		}) => exemptDevice({ data: { slug, address, action }, headers: headers() }),
		// Realtime skips the tab that queued it, so refetch here.
		onSuccess: () =>
			queryClient.invalidateQueries({ queryKey: fleetKeys.site(slug) }),
	});
}

const EXEMPT_WORDS: Record<ExemptEntry["state"], string> = {
	exempt: "exempt",
	adding: "being added",
	removing: "being removed",
};

function Blocked({ slug, view }: { slug: string; view: BoxHistoryView }) {
	const exempt = useExempt(slug);
	const listed = new Set(view.exempt.map((entry) => entry.address));
	return (
		<Section title="Blocked devices">
			<p className="text-sm text-muted-foreground">
				The Box blocks a device on the Site network that floods or scans it, for
				10 minutes to 1 hour. An exempt device is never blocked; the Box takes a
				change on its next apply, within 30 minutes.
			</p>
			{view.blocked === null ? (
				<p className="text-sm text-muted-foreground" data-testid="no-blocked">
					This Box has not reported blocked devices yet. It reports them once
					its fleet tools and the worker have the guard.
				</p>
			) : view.blocked.length === 0 ? (
				<p className="text-sm text-muted-foreground" data-testid="none-blocked">
					No device is blocked.
				</p>
			) : (
				<ul className="flex flex-col gap-2 text-sm" data-testid="blocked">
					{view.blocked.map((device) => (
						<BlockedRow
							key={`${device.ip} ${device.tier} ${device.port ?? ""}`}
							device={device}
							listed={listed}
							busy={exempt.isPending}
							onExempt={(address) => exempt.mutate({ address, action: "add" })}
						/>
					))}
				</ul>
			)}
			{view.blocked !== null && view.online === false ? (
				<p className="text-xs text-muted-foreground">
					The Box is offline: this is the list from the last time it answered.
				</p>
			) : null}

			<h3 className="text-sm font-medium">Exempt addresses</h3>
			{view.exempt.length === 0 ? (
				<p className="text-sm text-muted-foreground" data-testid="no-exempt">
					None.
				</p>
			) : (
				<ul className="flex flex-col gap-1 text-sm" data-testid="exempt">
					{view.exempt.map((entry) => (
						<li
							key={entry.address}
							className="flex flex-wrap items-center gap-3"
						>
							<code>{entry.address}</code>
							<Badge kind={entry.state === "exempt" ? "good" : "busy"}>
								{EXEMPT_WORDS[entry.state]}
							</Badge>
							<Button
								variant="outline"
								size="sm"
								disabled={entry.state !== "exempt" || exempt.isPending}
								onClick={() =>
									exempt.mutate({ address: entry.address, action: "remove" })
								}
							>
								Remove
							</Button>
						</li>
					))}
				</ul>
			)}
			<p className="text-xs text-muted-foreground">
				This list holds the exemptions made on this page. One made with{" "}
				<code>homelab fleet exempt</code> does not show here.
			</p>
			<ErrorNote error={exempt.error} />
		</Section>
	);
}

function BlockedRow({
	device,
	listed,
	busy,
	onExempt,
}: {
	device: BlockedDevice;
	listed: Set<string>;
	busy: boolean;
	onExempt: (address: string) => void;
}) {
	const address = exemptAddressOf(device.ip);
	return (
		<li className="flex flex-wrap items-center gap-x-4 gap-y-1 rounded-md border p-2">
			<code>{device.ip}</code>
			<span className="font-mono text-xs text-muted-foreground">
				{device.mac || "MAC unknown"}
			</span>
			<span>{blockReason(device)}</span>
			<span className="text-muted-foreground">
				until {clockTime(device.until)}
			</span>
			{address === null ? null : (
				<Button
					variant="outline"
					size="sm"
					className="ml-auto"
					disabled={busy || listed.has(address)}
					title={`Never block ${address}`}
					onClick={() => onExempt(address)}
				>
					{listed.has(address) ? "Exempt" : `Exempt ${address}`}
				</Button>
			)}
		</li>
	);
}

/** The reason or backup name an event carries, beside its message. */
function EventDetail({ fields }: { fields: Record<string, string> }) {
	const detail = eventDetail(fields);
	return detail === null ? null : (
		<span className="text-muted-foreground" data-testid="event-detail">
			{detail}
		</span>
	);
}

/** A kind the Box wrote no message for, in words. */
function kindWords(kind: string): string {
	return kind.replaceAll("_", " ");
}

function History({
	events,
	polledAt,
}: {
	events: BoxEventView[];
	polledAt: string | null;
}) {
	return (
		<Section title="History">
			{events.length === 0 ? (
				<p className="text-sm text-muted-foreground" data-testid="no-history">
					No events yet. The worker reads the Box's history every 10 minutes,
					once its fleet tools and the worker have it.
				</p>
			) : (
				<ul className="flex flex-col gap-1.5 text-sm" data-testid="history">
					{events.map((event) =>
						event.kind === HISTORY_GAP_KIND ? (
							<li
								key={event.id}
								className="rounded-md bg-muted px-2 py-1 text-muted-foreground"
								data-testid="history-gap"
							>
								Some earlier events were lost: the Box's journal dropped them
								before the fleet manager read them ({clockTime(event.at)}).
							</li>
						) : (
							<li key={event.id} className="flex flex-wrap gap-x-3">
								<span
									className="w-40 shrink-0 text-muted-foreground"
									title={event.at}
								>
									{clockTime(event.at)}
								</span>
								<span>{event.message || kindWords(event.kind)}</span>
								<EventDetail fields={event.fields} />
								{event.clockSet ? null : (
									<span
										className="text-xs text-muted-foreground"
										data-testid="clock-not-set"
									>
										(logged before the Box's clock was set, so the time may be
										wrong)
									</span>
								)}
							</li>
						),
					)}
				</ul>
			)}
			<p className="text-xs text-muted-foreground">
				Newest first, kept 90 days. The worker reads it with each status poll;
				the last was <When iso={polledAt} />.
			</p>
		</Section>
	);
}
