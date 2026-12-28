/**
 * The Site page's guard and history sections: the devices the Box's guard
 * blocks now, the addresses it never blocks, and the Box's own history
 * (power cuts, moved cables, restarts, blocks). Client safe.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CLIENT_ID_HEADER, clientId } from "@viktorbarzin/realtime/client";
import { Button } from "@viktorbarzin/ui";
import { type ReactNode, useState } from "react";
import { ErrorNote, Section, StatusBadge, When } from "#/components/fleet";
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

/** The Box's history and guard lists, re-read every 15 s so Exempt Requests show as they finish. */
export function useBoxHistory(slug: string) {
	return useQuery({
		queryKey: fleetKeys.boxHistory(slug),
		queryFn: () => getBoxHistory({ data: { slug } }),
		refetchInterval: 15_000,
	});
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
	exempt: "never blocked",
	adding: "being added",
	removing: "being removed",
};

/**
 * The devices the guard blocks now (page.blocked-when-any): nothing at all
 * while none is blocked, so a quiet Site shows no card for it.
 */
export function BlockedNow({
	slug,
	view,
}: {
	slug: string;
	view: BoxHistoryView;
}) {
	const exempt = useExempt(slug);
	if (view.blocked === null || view.blocked.length === 0) return null;
	const listed = new Set(view.exempt.map((entry) => entry.address));
	return (
		<Section title="Blocked devices">
			<p className="text-sm text-muted-foreground">
				The Box blocked these devices for flooding or scanning it. A block ends
				by itself within an hour. Never block keeps a device from being blocked
				again.
			</p>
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
			{view.online === false ? (
				<p className="text-xs text-muted-foreground">
					The Box is offline: this is the list from the last time it answered.
				</p>
			) : null}
			<ErrorNote error={exempt.error} />
		</Section>
	);
}

/** The addresses the guard never blocks, for the Settings tab. */
export function NeverBlocked({
	slug,
	view,
}: {
	slug: string;
	view: BoxHistoryView;
}) {
	const exempt = useExempt(slug);
	// The list only fills from Never block on a blocked device, so an empty one says nothing.
	if (view.exempt.length === 0) return null;
	return (
		<Section title="Never blocked">
			<p className="text-sm text-muted-foreground">
				The Box never blocks these devices. A change reaches the Box within 30
				minutes.
			</p>
			<ul className="flex flex-col gap-1 text-sm" data-testid="exempt">
				{view.exempt.map((entry) => (
					<li key={entry.address} className="flex flex-wrap items-center gap-3">
						<code>{entry.address}</code>
						<StatusBadge kind={entry.state === "exempt" ? "good" : "busy"}>
							{EXEMPT_WORDS[entry.state]}
						</StatusBadge>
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
					{listed.has(address) ? "Never blocked" : "Never block"}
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

/**
 * The Box's history, newest first. With `limit`, only the newest rows and a
 * link to the rest (page.recent-activity); without, the newest 15 and a
 * button that shows the older ones (page.activity-tab).
 */
export function History({
	events,
	polledAt,
	limit,
	more,
}: {
	events: BoxEventView[];
	polledAt: string | null;
	limit?: number;
	more?: ReactNode;
}) {
	const [all, setAll] = useState(false);
	const cap = limit ?? (all ? events.length : 15);
	const shown = events.slice(0, cap);
	const hidden = events.length - shown.length;
	return (
		<Section title={limit === undefined ? "Events" : "Recent events"}>
			{events.length === 0 ? (
				<p className="text-sm text-muted-foreground" data-testid="no-history">
					No events yet. They show here within 10 minutes of the Box reporting
					them.
				</p>
			) : (
				<ul className="flex flex-col gap-1.5 text-sm" data-testid="history">
					{shown.map((event) =>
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
							<li
								key={event.id}
								className="flex flex-col sm:flex-row sm:flex-wrap sm:gap-x-3"
							>
								<span
									className="shrink-0 text-xs text-muted-foreground sm:w-40 sm:text-sm"
									title={
										event.clockSet
											? event.at
											: "Logged before the Box's clock was set, so the time may be wrong"
									}
								>
									{clockTime(event.at)}
									{event.clockSet ? null : (
										<span data-testid="clock-not-set">
											{" "}
											(time may be wrong)
										</span>
									)}
								</span>
								<span>{event.message || kindWords(event.kind)}</span>
								<EventDetail fields={event.fields} />
							</li>
						),
					)}
				</ul>
			)}
			{hidden > 0 && limit === undefined ? (
				<Button
					variant="outline"
					size="sm"
					className="self-start"
					onClick={() => setAll(true)}
				>
					Show {hidden} older
				</Button>
			) : null}
			{more}
			{limit === undefined ? (
				<p className="text-xs text-muted-foreground">
					Newest first, kept 90 days. Last read <When iso={polledAt} />.
				</p>
			) : null}
		</Section>
	);
}
