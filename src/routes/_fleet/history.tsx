import { useQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";

import { ErrorNote, RequestStateBadge, When } from "#/components/fleet";
import { KIND_LABELS } from "#/lib/fleet";
import { fleetKeys } from "#/lib/query-keys";
import { getHistory } from "#/server/fleet.functions";
import type { RequestView } from "#/server/fleet.server";

/** Every Request, newest first, with what its command printed. */
export const Route = createFileRoute("/_fleet/history")({
	component: HistoryPage,
});

function target(r: RequestView): string {
	if (r.slug) return r.slug;
	if (r.kind === "run" || r.kind === "move") return "every Site";
	return r.args.domain ?? "";
}

function HistoryPage() {
	const history = useQuery({
		queryKey: fleetKeys.requests,
		queryFn: () => getHistory(),
	});
	return (
		<main className="flex flex-col gap-4">
			<h2 className="text-lg font-semibold">History</h2>
			{history.isPending ? (
				<p className="text-muted-foreground">Loading...</p>
			) : history.isError ? (
				<ErrorNote error={history.error} />
			) : history.data.length === 0 ? (
				<p className="text-muted-foreground" data-testid="no-requests">
					No Requests yet.
				</p>
			) : (
				<ul
					className="flex flex-col divide-y rounded-lg border"
					data-testid="history"
				>
					{history.data.map((r) => (
						<li
							key={r.id}
							className="flex flex-col gap-1 px-3 py-2 text-sm"
							data-testid="request"
						>
							<div className="flex flex-wrap items-center gap-x-3 gap-y-1">
								<span className="w-28 text-muted-foreground">
									<When iso={r.createdAt} />
								</span>
								<span className="font-medium">{KIND_LABELS[r.kind]}</span>
								{r.slug ? (
									<Link
										to="/sites/$slug"
										params={{ slug: r.slug }}
										className="underline-offset-4 hover:underline"
									>
										{r.slug}
									</Link>
								) : (
									<span>{target(r)}</span>
								)}
								{r.kind === "move" ? (
									<span className="text-muted-foreground">
										to {r.args.domain}
									</span>
								) : null}
								<RequestStateBadge state={r.state} />
								<span className="text-muted-foreground">
									by {r.requestedBy}
								</span>
							</div>
							{r.output ? (
								<details>
									<summary className="cursor-pointer text-xs text-muted-foreground">
										Output
									</summary>
									<pre className="mt-1 max-h-96 overflow-auto rounded bg-muted p-2 text-xs whitespace-pre-wrap">
										{r.output}
									</pre>
								</details>
							) : null}
						</li>
					))}
				</ul>
			)}
		</main>
	);
}
