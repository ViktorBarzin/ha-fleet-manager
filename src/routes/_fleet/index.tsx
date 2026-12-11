import { useMutation, useQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { CLIENT_ID_HEADER, clientId } from "@viktorbarzin/realtime/client";

import { app } from "#/app.config";
import { ErrorNote, Online, RunResult, When } from "#/components/fleet";
import { StageCell } from "#/components/stages";
import { Button } from "#/components/ui/button";
import { type PlanView, type SiteStatus, shortRelease } from "#/lib/fleet";
import { fleetKeys } from "#/lib/query-keys";
import { type Stage, type StageState, siteStage } from "#/lib/stages";
import { getFleet, runNow } from "#/server/fleet.functions";

/**
 * The Fleet: every Site with its Stage, from a planned name to a Live Box,
 * and its last status as the worker last polled it.
 */
export const Route = createFileRoute("/_fleet/")({
	component: FleetPage,
});

const headers = () => ({ [CLIENT_ID_HEADER]: clientId() });

interface Row {
	slug: string;
	serial: string | null;
	status: SiteStatus | null;
	plan: PlanView | null;
	stage: Stage;
}

type Fleet = Awaited<ReturnType<typeof getFleet>>;

function fleetRows(fleet: Fleet, now: Date): Row[] {
	const entries = new Map(
		fleet.boot.ok ? fleet.boot.entries.map((e) => [e.serial, e]) : [],
	);
	const enrolled = new Set(fleet.sites.map((s) => s.status.slug));
	const rows: Row[] = fleet.sites.map(({ status }) => ({
		slug: status.slug,
		serial: status.serial,
		status,
		plan: null,
		stage: siteStage({
			now,
			plan: null,
			enroll: null,
			entry: entries.get(status.serial) ?? null,
			events: null,
			status,
		}),
	}));
	for (const plan of fleet.plans) {
		if (enrolled.has(plan.slug)) continue;
		rows.push({
			slug: plan.slug,
			serial: plan.serviceTag,
			status: null,
			plan,
			stage: siteStage({
				now,
				plan,
				enroll: fleet.enrolls[plan.slug] ?? null,
				entry: plan.serviceTag ? (entries.get(plan.serviceTag) ?? null) : null,
				events: null,
				status: null,
			}),
		});
	}
	return rows.sort((a, b) => a.slug.localeCompare(b.slug));
}

const SUMMARY: { state: StageState; label: string }[] = [
	{ state: "problem", label: "need a look" },
	{ state: "waiting", label: "waiting" },
	{ state: "working", label: "in progress" },
	{ state: "done", label: "live" },
];

function Summary({ rows }: { rows: Row[] }) {
	return (
		<p className="flex flex-wrap gap-x-4 gap-y-1 text-sm" data-testid="summary">
			{SUMMARY.map(({ state, label }) => {
				const n = rows.filter((r) => r.stage.state === state).length;
				return n === 0 ? null : (
					<span key={state}>
						<span className="font-semibold">{n}</span> {label}
					</span>
				);
			})}
		</p>
	);
}

function FleetPage() {
	const fleet = useQuery({
		queryKey: fleetKeys.sites,
		queryFn: () => getFleet(),
		refetchInterval: app.pollMs * 6,
	});
	const run = useMutation({
		mutationFn: (slug: string | null) =>
			runNow({ data: { slug }, headers: headers() }),
	});
	const polled = fleet.data?.sites
		.map((s) => s.polledAt)
		.sort()
		.at(-1);
	const rows = fleet.data ? fleetRows(fleet.data, new Date()) : [];

	return (
		<main className="flex flex-col gap-4">
			<div className="flex flex-wrap items-center justify-between gap-3">
				<div>
					<h2 className="text-lg font-semibold">Fleet</h2>
					<p className="text-sm text-muted-foreground">
						Status from each Box every 10 minutes
						{polled ? (
							<>
								, last polled <When iso={polled} />
							</>
						) : null}
						.
					</p>
				</div>
				<Button
					onClick={() => run.mutate(null)}
					disabled={run.isPending || !fleet.data?.sites.length}
				>
					Run all
				</Button>
			</div>
			{run.isSuccess ? (
				<output className="text-sm text-muted-foreground" data-testid="queued">
					Queued. Follow it in{" "}
					<Link to="/history" className="underline">
						History
					</Link>
					.
				</output>
			) : null}
			<ErrorNote error={run.error} />
			{fleet.data && !fleet.data.boot.ok ? (
				<p className="text-sm text-muted-foreground">
					Install steps are not shown: {fleet.data.boot.reason}.
				</p>
			) : null}
			{fleet.isPending ? (
				<p className="text-muted-foreground">Loading...</p>
			) : fleet.isError ? (
				<ErrorNote error={fleet.error} />
			) : rows.length === 0 ? (
				<p className="text-muted-foreground" data-testid="no-sites">
					No Sites yet.{" "}
					<Link to="/enroll" className="underline">
						Enroll
					</Link>{" "}
					the first Box.{" "}
					<Link to="/how" className="underline">
						How it works
					</Link>{" "}
					shows every step.
				</p>
			) : (
				<>
					<Summary rows={rows} />
					<div className="overflow-x-auto rounded-lg border">
						<table className="w-full text-sm" data-testid="sites">
							<thead className="bg-muted/50 text-left text-xs text-muted-foreground">
								<tr>
									<th className="px-3 py-2 font-medium">Site</th>
									<th className="px-3 py-2 font-medium">Stage</th>
									<th className="px-3 py-2 font-medium">Service tag</th>
									<th className="px-3 py-2 font-medium">Domain</th>
									<th className="px-3 py-2 font-medium">VPN</th>
									<th className="px-3 py-2 font-medium">Last Run</th>
									<th className="px-3 py-2 font-medium">Release, HA</th>
									<th className="px-3 py-2" />
								</tr>
							</thead>
							<tbody>
								{rows.map((row) => (
									<tr
										key={row.slug}
										className="border-t align-top"
										data-testid="site"
									>
										<td className="px-3 py-2 font-medium">
											<Link
												to="/sites/$slug"
												params={{ slug: row.slug }}
												className="underline-offset-4 hover:underline"
											>
												{row.slug}
											</Link>
											{row.status?.error ? (
												<div className="text-xs font-normal text-destructive">
													{row.status.error}
												</div>
											) : null}
										</td>
										<td className="px-3 py-2">
											<StageCell stage={row.stage} />
										</td>
										<td className="px-3 py-2 font-mono text-xs">
											{row.serial ?? ""}
										</td>
										{row.status ? (
											<StatusCells status={row.status} />
										) : (
											<td
												colSpan={4}
												className="px-3 py-2 text-xs text-muted-foreground"
											>
												{row.plan?.location}
											</td>
										)}
										<td className="px-3 py-2 text-right">
											{row.status ? (
												<Button
													size="sm"
													variant="outline"
													onClick={() => run.mutate(row.slug)}
													disabled={run.isPending}
												>
													Run now
												</Button>
											) : null}
										</td>
									</tr>
								))}
							</tbody>
						</table>
					</div>
				</>
			)}
		</main>
	);
}

/** Domain, VPN, last Run, Release and HA version of a Site in the fleet. */
function StatusCells({ status }: { status: SiteStatus }) {
	return (
		<>
			<td className="px-3 py-2">
				<div className="flex flex-col gap-0.5">
					<span>{status.domain}</span>
					{status.follows_default ? null : (
						<span className="text-xs text-muted-foreground">own domain</span>
					)}
				</div>
			</td>
			<td className="px-3 py-2">
				<div className="flex flex-col gap-0.5">
					<Online online={status.online} />
					{status.online ? null : (
						<span className="text-xs text-muted-foreground">
							seen <When iso={status.last_seen} />
						</span>
					)}
				</div>
			</td>
			<td className="px-3 py-2">
				<RunResult run={status.run} />
			</td>
			<td className="px-3 py-2 text-xs">
				<div className="font-mono" title={status.run?.release ?? ""}>
					{shortRelease(status.run?.release)}
				</div>
				<div>{status.run?.ha_version ?? ""}</div>
			</td>
		</>
	);
}
