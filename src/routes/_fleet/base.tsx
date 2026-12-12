import { useQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";

import { ErrorNote, Section, When } from "#/components/fleet";
import { formatBytes, GOLDEN_SAVE_COMMAND } from "#/lib/backups";
import { fleetKeys } from "#/lib/query-keys";
import { getGolden } from "#/server/fleet.functions";

/** The current golden backup, the base every provisioning starts from (golden.shown). */
export const Route = createFileRoute("/_fleet/base")({
	component: BasePage,
});

function BasePage() {
	const golden = useQuery({
		queryKey: fleetKeys.golden,
		queryFn: () => getGolden(),
	});
	return (
		<main className="flex flex-col gap-4">
			<h2 className="text-lg font-semibold">Golden backup</h2>
			<Section title="Current golden backup">
				{golden.isPending ? (
					<p className="text-sm text-muted-foreground">Loading...</p>
				) : golden.isError ? (
					<ErrorNote error={golden.error} />
				) : golden.data.kind === "not-read" ? (
					<p
						className="text-sm text-muted-foreground"
						data-testid="golden-not-read"
					>
						The backup store is not read yet. The worker reads it within 10
						minutes.
					</p>
				) : golden.data.kind === "none" ? (
					<p
						className="text-sm text-muted-foreground"
						data-testid="golden-none"
					>
						No golden backup is saved. Boxes are provisioned from a fresh Home
						Assistant. Store read <When iso={golden.data.readAt} />.
					</p>
				) : (
					<dl
						className="grid grid-cols-[max-content_1fr] gap-x-6 gap-y-1.5 text-sm"
						data-testid="golden"
					>
						<dt className="text-muted-foreground">SHA-256</dt>
						<dd className="font-mono break-all">{golden.data.sha256}</dd>
						<dt className="text-muted-foreground">Size</dt>
						<dd>{formatBytes(golden.data.bytes)}</dd>
						<dt className="text-muted-foreground">Made</dt>
						<dd>
							{golden.data.made_at ? (
								<When iso={golden.data.made_at} />
							) : (
								"unknown"
							)}
						</dd>
						<dt className="text-muted-foreground">Saved</dt>
						<dd>
							<When iso={golden.data.saved_at} /> by {golden.data.saved_by}
						</dd>
						<dt className="text-muted-foreground">Store read</dt>
						<dd>
							<When iso={golden.data.readAt} />
						</dd>
					</dl>
				)}
			</Section>
			<Section title="Replace it">
				<p className="text-sm">
					Set up one Home Assistant the way every new client should get it, make
					an encrypted backup and download it with its key. Then, on the devvm:
				</p>
				<pre className="overflow-x-auto rounded-md bg-muted p-3 text-sm">
					<code data-testid="golden-command">{GOLDEN_SAVE_COMMAND}</code>
				</pre>
				<p className="text-sm text-muted-foreground">
					It asks for the backup's key and its owner login, never on the command
					line. Every Box provisioned afterwards, new or Reset, starts from it;
					Boxes already provisioned do not change. The page shows it after the
					worker's next read of the store, within 10 minutes.
				</p>
			</Section>
		</main>
	);
}
