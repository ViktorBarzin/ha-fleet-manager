import { useQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";

import { ErrorNote, RequestStateBadge, When } from "#/components/fleet";
import { hostname, SITE_PLACEHOLDER } from "#/lib/domains";
import { kindLabel } from "#/lib/fleet";
import { fleetKeys } from "#/lib/query-keys";
import { renamePair } from "#/lib/rename";
import { getHistory } from "#/server/fleet.functions";
import type { RequestView } from "#/server/fleet.server";

/** Every Request, newest first, with what its command printed. */
export const Route = createFileRoute("/_fleet/history")({
	component: HistoryPage,
});

function target(r: RequestView): string {
	if (r.kind === "run") return "every Site";
	if (r.kind === "default-domain") return "fleet default";
	return r.args.domain ?? "";
}

/** Where a domain change sends the Boxes; null for other kinds. */
function destination(r: RequestView): string | null {
	if (r.kind !== "default-domain" && r.kind !== "site-domain") return null;
	const { domain, host_prefix = "" } = r.args;
	if (domain === undefined) return "to the fleet default";
	return `to ${hostname({ domain, host_prefix }, r.slug ?? SITE_PLACEHOLDER)}`;
}

function SiteLink({ slug }: { slug: string }) {
	return (
		<Link
			to="/sites/$slug"
			params={{ slug }}
			className="underline-offset-4 hover:underline"
		>
			{slug}
		</Link>
	);
}

/** Both slugs of a rename, each a link: the old slug's page points to the new one. */
function RenameSlugs({ request }: { request: RequestView }) {
	const pair = renamePair(request);
	if (pair === null) return null;
	return (
		<span data-testid="rename-slugs">
			<SiteLink slug={pair.from} /> to <SiteLink slug={pair.to} />
		</span>
	);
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
								<span className="font-medium">{kindLabel(r.kind)}</span>
								{renamePair(r) ? (
									<RenameSlugs request={r} />
								) : r.slug ? (
									<SiteLink slug={r.slug} />
								) : (
									<span>{target(r)}</span>
								)}
								{destination(r) ? (
									<span className="text-muted-foreground">
										{destination(r)}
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
