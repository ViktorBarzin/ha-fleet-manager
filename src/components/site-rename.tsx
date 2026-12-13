/**
 * Renaming a Site from its page: the Rename card, the notice that follows
 * a rename, "Finish rename" for one that stopped, and the old slug's
 * pointer to the new one. Client-safe.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { CLIENT_ID_HEADER, clientId } from "@viktorbarzin/realtime/client";
import { useEffect, useState } from "react";

import {
	ErrorNote,
	Field,
	RequestStateBadge,
	Section,
} from "#/components/fleet";
import { Button } from "#/components/ui/button";
import { Input } from "#/components/ui/input";
import type { RequestState } from "#/lib/fleet";
import { fleetKeys } from "#/lib/query-keys";
import { renameSlugRefusal } from "#/lib/rename";
import { getSiteRename, renameSite } from "#/server/fleet.functions";
import type { RenameView } from "#/server/rename.server";

const headers = () => ({ [CLIENT_ID_HEADER]: clientId() });

function inProgress(rename: RenameView | null): boolean {
	return rename?.state === "queued" || rename?.state === "running";
}

/**
 * The newest rename that names this Site. When a rename this page queued or
 * watched finishes, the page opens the new slug's page by itself once the
 * worker has moved the Site's rows there.
 */
export function useSiteRename(slug: string) {
	const [following, setFollowing] = useState<number | null>(null);
	const query = useQuery({
		queryKey: fleetKeys.rename(slug),
		queryFn: () => getSiteRename({ data: { slug } }),
		// Realtime refetches it on every Request change; this is the fallback
		// while a rename is followed.
		refetchInterval: (q) => {
			const rename = q.state.data ?? null;
			if (inProgress(rename)) return 5_000;
			return rename?.id === following && !rename.moved ? 5_000 : false;
		},
	});
	const rename = query.data ?? null;
	const navigate = useNavigate();
	useEffect(() => {
		if (rename === null) return;
		if (inProgress(rename)) setFollowing(rename.id);
		else if (
			rename.id === following &&
			rename.state === "done" &&
			rename.from === slug &&
			rename.moved
		)
			void navigate({ to: "/sites/$slug", params: { slug: rename.to } });
	}, [rename, following, slug, navigate]);
	return { rename, follow: setFollowing };
}

/** Queue the rename `from` to `to` as this admin; the page follows the Request it queued. */
function useQueueRename(follow: (id: number) => void) {
	const queryClient = useQueryClient();
	return useMutation({
		mutationFn: (input: { from: string; to: string; confirm: string }) =>
			renameSite({
				data: { slug: input.from, to: input.to, confirm: input.confirm },
				headers: headers(),
			}),
		// Realtime skips the tab that queued it, so refetch here.
		onSuccess: ({ id }, input) => {
			follow(id);
			return Promise.all([
				queryClient.invalidateQueries({ queryKey: fleetKeys.requests }),
				// The Site page's Requests list sits under the Site's key.
				queryClient.invalidateQueries({ queryKey: fleetKeys.site(input.from) }),
			]);
		},
	});
}

/**
 * What a rename means for this page, at the top: in progress, stopped with
 * "Finish rename", stopped before it changed anything (the Rename card
 * stays), done and moved to the new slug (rename.old-page), or arrived
 * from the old slug before the first status under the new one.
 */
export function RenameNotice({
	slug,
	rename,
	follow,
	hasStatus,
}: {
	slug: string;
	rename: RenameView | null;
	follow: (id: number) => void;
	hasStatus: boolean;
}) {
	if (rename === null) return null;
	if (inProgress(rename))
		return (
			<Section title="Rename">
				<p
					className="flex flex-wrap items-center gap-2 text-sm"
					data-testid="rename-progress"
				>
					Renaming {rename.from} to {rename.to}
					<RequestStateBadge state={rename.state as RequestState} />
				</p>
				<p className="text-xs text-muted-foreground">
					It takes a few minutes; the Site's address is down for 1 to 2 of them.
					This page opens {rename.to} when it is done.
				</p>
			</Section>
		);
	if (rename.unfinished)
		return <FinishRename rename={rename} follow={follow} />;
	if (rename.state === "failed")
		return (
			<p className="text-sm text-muted-foreground" data-testid="rename-refused">
				The rename of {rename.from} to {rename.to} stopped before it changed
				anything{rename.reason ? `: ${rename.reason}` : ""}. Rename the Site
				again under Settings, Rarely needed.
			</p>
		);
	if (rename.state === "done" && rename.from === slug)
		return (
			<p className="text-sm" data-testid="renamed-to">
				This Site was renamed to{" "}
				<Link
					to="/sites/$slug"
					params={{ slug: rename.to }}
					className="font-medium underline"
				>
					{rename.to}
				</Link>
				.
			</p>
		);
	if (rename.state === "done" && !hasStatus)
		return (
			<p className="text-sm text-muted-foreground" data-testid="renamed-from">
				This Site was renamed from {rename.from}. Its status shows here after
				the next status poll, within 10 minutes.
			</p>
		);
	return null;
}

/** A rename that stopped: which step, and the button that queues the same pair again (rename.resume). */
function FinishRename({
	rename,
	follow,
}: {
	rename: RenameView;
	follow: (id: number) => void;
}) {
	const finish = useQueueRename(follow);
	return (
		<Section title="Rename stopped">
			<p className="text-sm" data-testid="rename-stopped">
				The rename of {rename.from} to {rename.to} stopped
				{rename.reason ? `: ${rename.reason}` : ""}. The Site keeps working.
				Finishing it skips the steps already done.
			</p>
			<Button
				className="self-start"
				onClick={() =>
					finish.mutate({
						from: rename.from,
						to: rename.to,
						confirm: rename.from,
					})
				}
				disabled={finish.isPending || finish.isSuccess}
			>
				Finish rename to {rename.to}
			</Button>
			<ErrorNote error={finish.error} />
		</Section>
	);
}

/**
 * The Rename card (rename.request): the new slug, the current slug typed
 * again, and the button. The slug rules are checked as you type; the
 * server's refusal (a slug in use) shows under the field too.
 */
export function RenameCard({
	slug,
	rename,
	follow,
}: {
	slug: string;
	rename: RenameView | null;
	follow: (id: number) => void;
}) {
	const [to, setTo] = useState("");
	const [typed, setTyped] = useState("");
	const [touched, setTouched] = useState(false);
	// The form opens on a press, so the Settings tab stays short (page.rare-actions-folded).
	const [open, setOpen] = useState(false);
	const queue = useQueueRename(follow);
	// An unfinished rename shows in the notice above, with its Finish button.
	if (rename?.unfinished) return null;
	// In progress: say so here too, where the admin pressed Rename; the
	// notice at the top of the page is out of view.
	if (rename !== null && inProgress(rename))
		return (
			<Section title="Rename this Site">
				<p
					className="flex flex-wrap items-center gap-2 text-sm"
					data-testid="rename-card-progress"
				>
					Renaming {rename.from} to {rename.to}
					<RequestStateBadge state={rename.state as RequestState} />
				</p>
				<p className="text-xs text-muted-foreground">
					This page opens {rename.to} when it is done.
				</p>
			</Section>
		);
	const refused = renameSlugRefusal(slug, to.trim());
	const shown =
		(touched && to !== "" ? refused : null) ??
		(queue.error instanceof Error ? queue.error.message : null);
	return (
		<Section
			title="Rename this Site"
			actions={
				open ? null : (
					<Button variant="outline" size="sm" onClick={() => setOpen(true)}>
						Rename
					</Button>
				)
			}
		>
			<p className="text-sm text-muted-foreground">
				Gives the Site a new name, in its address too. Home Assistant keeps its
				setup and logins. The address is down for 1 to 2 minutes.
			</p>
			{open ? (
				<form
					className="flex max-w-md flex-col gap-3"
					noValidate
					onSubmit={(event) => {
						event.preventDefault();
						setTouched(true);
						if (refused === null && typed === slug)
							queue.mutate({ from: slug, to: to.trim(), confirm: typed });
					}}
				>
					<Field id="rename-to" label="New name" error={shown ?? undefined}>
						<Input
							id="rename-to"
							value={to}
							onChange={(event) => {
								setTo(event.target.value);
								setTouched(true);
								queue.reset();
							}}
							className="font-mono"
							autoComplete="off"
							aria-invalid={shown ? true : undefined}
						/>
					</Field>
					<Field id="rename-confirm" label={`Type ${slug} to confirm`}>
						<Input
							id="rename-confirm"
							value={typed}
							onChange={(event) => setTyped(event.target.value)}
							className="font-mono"
							autoComplete="off"
						/>
					</Field>
					<Button
						type="submit"
						className="self-start"
						disabled={refused !== null || typed !== slug || queue.isPending}
					>
						Rename
					</Button>
				</form>
			) : null}
		</Section>
	);
}
