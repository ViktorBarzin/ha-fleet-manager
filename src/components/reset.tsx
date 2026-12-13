/**
 * The Site page's Reset section: a Reset button with a dialog that needs
 * the slug typed (reset.fleet-manager), and the newest Reset's steps from
 * the Box's history (reset.reports). Client safe.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CLIENT_ID_HEADER, clientId } from "@viktorbarzin/realtime/client";
import { AlertDialog } from "radix-ui";
import { useState } from "react";

import { Badge, ErrorNote, Section, When } from "#/components/fleet";
import { Button } from "#/components/ui/button";
import { Input } from "#/components/ui/input";
import { fleetKeys } from "#/lib/query-keys";
import type { ResetPhase, ResetView } from "#/lib/reset";
import {
	getResetState,
	resetSite,
	withdrawResetRequest,
} from "#/server/fleet.functions";

const headers = () => ({ [CLIENT_ID_HEADER]: clientId() });

const PHASE_WORDS: Record<ResetPhase, string> = {
	queued: "Queued",
	running: "Running",
	stalled: "No result reported",
	provisioned: "Provisioned",
	provision_failed: "Provision failed",
	failed: "Not started",
};

const PHASE_TONE = {
	queued: "busy",
	running: "busy",
	stalled: "bad",
	provisioned: "good",
	provision_failed: "bad",
	failed: "bad",
} as const satisfies Record<ResetPhase, string>;

const BY_WORDS = {
	"fleet-manager": "the fleet manager",
	"home-assistant": "Home Assistant",
} as const;

/** The Site's last Reset; the Site page shows a running one above its tabs. */
export function useResetState(slug: string) {
	return useQuery({
		queryKey: fleetKeys.reset(slug),
		queryFn: () => getResetState({ data: { slug } }),
		// Steps arrive with the worker's status poll; re-read while one runs.
		refetchInterval: (query) => (query.state.data?.running ? 30_000 : false),
	});
}

export function ResetSection({
	slug,
	online,
}: {
	slug: string;
	online: boolean;
}) {
	const state = useResetState(slug);
	const running = state.data?.running ?? false;
	return (
		<Section
			title="Reset"
			actions={
				<ResetDialog slug={slug} disabled={running || state.isPending} />
			}
		>
			<p className="text-sm text-muted-foreground">
				Wipes Home Assistant and sets it up again from the golden backup, with
				the Site's own logins. It is down for up to an hour. The Box backs it up
				first when it can; Home Assistant's Backups page restores that backup.
			</p>
			{state.isError ? <ErrorNote error={state.error} /> : null}
			{state.data ? (
				<ResetSteps view={state.data} online={online} slug={slug} />
			) : null}
		</Section>
	);
}

function ResetSteps({
	view,
	online,
	slug,
}: {
	view: ResetView;
	online: boolean;
	slug: string;
}) {
	return (
		<div className="flex flex-col gap-2 text-sm" data-testid="reset-state">
			<div className="flex flex-wrap items-center gap-2">
				<span className="font-medium">Last Reset</span>
				<Badge kind={PHASE_TONE[view.phase]} testId="reset-phase">
					{PHASE_WORDS[view.phase]}
				</Badge>
				{view.by ? (
					<span className="text-muted-foreground">
						started from {BY_WORDS[view.by]}
					</span>
				) : null}
			</div>
			{view.note ? (
				<p className="text-destructive" data-testid="reset-note">
					{view.note}
				</p>
			) : null}
			{view.phase === "queued" ? (
				<p className="text-muted-foreground">
					{online
						? "The Box reports each step; they show here after the next status poll, within 10 minutes."
						: "Waiting for the Box to come online. The Reset runs once a status poll sees it online."}
				</p>
			) : null}
			{view.withdrawable ? <WithdrawButton slug={slug} /> : null}
			{view.steps.length > 0 ? (
				<ol className="flex flex-col gap-1">
					{view.steps.map((step) => (
						<li
							key={`${step.kind}-${step.at}`}
							className="flex flex-wrap gap-3"
						>
							<span className="w-28 text-muted-foreground">
								<When iso={step.at} />
							</span>
							<span className="font-medium">{step.label}</span>
							{step.detail ? (
								<span className="text-muted-foreground">{step.detail}</span>
							) : null}
						</li>
					))}
				</ol>
			) : null}
		</div>
	);
}

function WithdrawButton({ slug }: { slug: string }) {
	const queryClient = useQueryClient();
	const withdraw = useMutation({
		mutationFn: () =>
			withdrawResetRequest({ data: { slug }, headers: headers() }),
		onSuccess: async () => {
			await queryClient.invalidateQueries({ queryKey: fleetKeys.site(slug) });
		},
	});
	return (
		<div className="flex flex-col gap-2">
			<div>
				<Button
					variant="outline"
					size="sm"
					disabled={withdraw.isPending}
					onClick={() => withdraw.mutate()}
				>
					Cancel the Reset
				</Button>
			</div>
			<ErrorNote error={withdraw.error} />
		</div>
	);
}

function ResetDialog({ slug, disabled }: { slug: string; disabled: boolean }) {
	const [open, setOpen] = useState(false);
	const [typed, setTyped] = useState("");
	const queryClient = useQueryClient();
	const reset = useMutation({
		mutationFn: () =>
			resetSite({ data: { slug, confirm: typed }, headers: headers() }),
		onSuccess: async () => {
			setOpen(false);
			setTyped("");
			// Realtime skips the tab that queued it, so refetch here.
			await queryClient.invalidateQueries({ queryKey: fleetKeys.site(slug) });
		},
	});
	return (
		<AlertDialog.Root
			open={open}
			onOpenChange={(next) => {
				setOpen(next);
				if (!next) {
					setTyped("");
					reset.reset();
				}
			}}
		>
			<AlertDialog.Trigger asChild>
				<Button variant="outline" size="sm" disabled={disabled}>
					Reset
				</Button>
			</AlertDialog.Trigger>
			<AlertDialog.Portal>
				<AlertDialog.Overlay className="fixed inset-0 z-40 bg-black/50" />
				<AlertDialog.Content className="fixed top-1/2 left-1/2 z-50 flex w-[min(32rem,calc(100vw-2rem))] -translate-x-1/2 -translate-y-1/2 flex-col gap-3 rounded-lg border bg-background p-5 shadow-lg">
					<AlertDialog.Title className="text-base font-semibold">
						Reset {slug}?
					</AlertDialog.Title>
					<AlertDialog.Description className="text-sm text-muted-foreground">
						Home Assistant on this Box is wiped: its configuration, history,
						add-ons and the backups on the Box. Backups in the store stay. The
						Box provisions Home Assistant again with the Site's own logins.
					</AlertDialog.Description>
					<form
						className="flex flex-col gap-3"
						onSubmit={(event) => {
							event.preventDefault();
							if (typed === slug) reset.mutate();
						}}
					>
						<Input
							aria-label="Type the slug to confirm the Reset"
							placeholder={`Type ${slug} to confirm`}
							value={typed}
							onChange={(event) => setTyped(event.target.value)}
							autoComplete="off"
						/>
						<ErrorNote error={reset.error} />
						<div className="flex justify-end gap-2">
							<AlertDialog.Cancel asChild>
								<Button type="button" variant="outline">
									Cancel
								</Button>
							</AlertDialog.Cancel>
							<Button
								type="submit"
								variant="destructive"
								disabled={typed !== slug || reset.isPending}
							>
								Reset {slug}
							</Button>
						</div>
					</form>
				</AlertDialog.Content>
			</AlertDialog.Portal>
		</AlertDialog.Root>
	);
}
