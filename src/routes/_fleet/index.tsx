import { useMutation, useQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { CLIENT_ID_HEADER, clientId } from "@viktorbarzin/realtime/client";

import { app } from "#/app.config";
import { ErrorNote, Online, RunResult, When } from "#/components/fleet";
import { Button } from "#/components/ui/button";
import { shortRelease } from "#/lib/fleet";
import { fleetKeys } from "#/lib/query-keys";
import { getSites, runNow } from "#/server/fleet.functions";

/** The Fleet: every Site's last status, as the worker last polled it. */
export const Route = createFileRoute("/_fleet/")({
	component: FleetPage,
});

const headers = () => ({ [CLIENT_ID_HEADER]: clientId() });

function FleetPage() {
	const sites = useQuery({
		queryKey: fleetKeys.sites,
		queryFn: () => getSites(),
		refetchInterval: app.pollMs * 6,
	});
	const run = useMutation({
		mutationFn: (slug: string | null) =>
			runNow({ data: { slug }, headers: headers() }),
	});
	const polled = sites.data
		?.map((s) => s.polledAt)
		.sort()
		.at(-1);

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
					disabled={run.isPending || !sites.data?.length}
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
			{sites.isPending ? (
				<p className="text-muted-foreground">Loading...</p>
			) : sites.isError ? (
				<ErrorNote error={sites.error} />
			) : sites.data.length === 0 ? (
				<p className="text-muted-foreground" data-testid="no-sites">
					No Sites yet.{" "}
					<Link to="/enroll" className="underline">
						Enroll
					</Link>{" "}
					the first Box.
				</p>
			) : (
				<div className="overflow-x-auto rounded-lg border">
					<table className="w-full text-sm" data-testid="sites">
						<thead className="bg-muted/50 text-left text-xs text-muted-foreground">
							<tr>
								<th className="px-3 py-2 font-medium">Site</th>
								<th className="px-3 py-2 font-medium">Service tag</th>
								<th className="px-3 py-2 font-medium">Connection</th>
								<th className="px-3 py-2 font-medium">VPN</th>
								<th className="px-3 py-2 font-medium">Last Run</th>
								<th className="px-3 py-2 font-medium">Release</th>
								<th className="px-3 py-2 font-medium">HA</th>
								<th className="px-3 py-2" />
							</tr>
						</thead>
						<tbody>
							{sites.data.map(({ status }) => (
								<tr
									key={status.slug}
									className="border-t align-top"
									data-testid="site"
								>
									<td className="px-3 py-2 font-medium">
										<Link
											to="/sites/$slug"
											params={{ slug: status.slug }}
											className="underline-offset-4 hover:underline"
										>
											{status.slug}
										</Link>
										{status.error ? (
											<div className="text-xs font-normal text-destructive">
												{status.error}
											</div>
										) : null}
									</td>
									<td className="px-3 py-2 font-mono text-xs">
										{status.serial}
									</td>
									<td className="px-3 py-2">{status.connection}</td>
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
									<td
										className="px-3 py-2 font-mono text-xs"
										title={status.run?.release ?? ""}
									>
										{shortRelease(status.run?.release)}
									</td>
									<td className="px-3 py-2">{status.run?.ha_version ?? ""}</td>
									<td className="px-3 py-2 text-right">
										<Button
											size="sm"
											variant="outline"
											onClick={() => run.mutate(status.slug)}
											disabled={run.isPending}
										>
											Run now
										</Button>
									</td>
								</tr>
							))}
						</tbody>
					</table>
				</div>
			)}
		</main>
	);
}
