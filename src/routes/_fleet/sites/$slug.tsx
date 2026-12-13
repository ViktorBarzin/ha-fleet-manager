import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { CLIENT_ID_HEADER, clientId } from "@viktorbarzin/realtime/client";
import { useState } from "react";

import { BoxGuardAndHistory } from "#/components/box-history";
import { BoxDomainFields } from "#/components/domain-picker";
import {
	BoxWarnings,
	ErrorNote,
	Online,
	Queued,
	RequestStateBadge,
	RunResult,
	Section,
	When,
} from "#/components/fleet";
import { ProfileField } from "#/components/profile-field";
import { ResetSection } from "#/components/reset";
import { SitePhotoCard } from "#/components/site-photo";
import {
	RenameCard,
	RenameNotice,
	useSiteRename,
} from "#/components/site-rename";
import { InstallBar, Timeline } from "#/components/stages";
import { Button } from "#/components/ui/button";
import { Input } from "#/components/ui/input";
import { BACKUP_SETTINGS, STORE_SETUP_HINT } from "#/lib/backups";
import { canMoveBox, hostname } from "#/lib/domains";
import {
	APPLY_HINT,
	type DomainChoice,
	enrollInput,
	kindLabel,
	type PlanView,
	type SiteStatus,
	shortRelease,
} from "#/lib/fleet";
import { preselectProfile } from "#/lib/profiles";
import {
	type InstallProgress,
	installInProgress,
	installProgress,
} from "#/lib/progress";
import { fleetKeys } from "#/lib/query-keys";
import { renamePair } from "#/lib/rename";
import {
	lockedReport,
	PCR_MEANINGS,
	type Stage,
	siteStage,
} from "#/lib/stages";
import {
	dropPlan,
	enrollPlanned,
	getDomains,
	getProfiles,
	getSiteEvents,
	getSitePage,
	removeSite,
	rotateTunnel,
	runNow,
	setSiteDomain,
	showLogins,
	showRecoveryKey,
} from "#/server/fleet.functions";
import type { DomainListView } from "#/server/fleet.server";

/** One Site: its status, actions, blocked devices, history, logins, enrollment events and Requests. */
export const Route = createFileRoute("/_fleet/sites/$slug")({
	component: SitePage,
});

const headers = () => ({ [CLIENT_ID_HEADER]: clientId() });

function SitePage() {
	const { slug } = Route.useParams();
	const page = useQuery({
		queryKey: fleetKeys.site(slug),
		queryFn: () => getSitePage({ data: { slug } }),
		// Its Requests list is keyed under the Site, so refetch it now and then.
		refetchInterval: 15_000,
	});
	const events = useQuery({
		queryKey: fleetKeys.events(slug),
		queryFn: () => getSiteEvents({ data: { slug } }),
		// The boot server has no push, so an install in progress moves on a poll:
		// every 10 seconds while the Box installs, else every 30.
		refetchInterval: (query) => {
			const data = query.state.data;
			return data?.ok && installInProgress(data.events) ? 10_000 : 30_000;
		},
	});
	const { rename, follow } = useSiteRename(slug);
	const [queued, setQueued] = useState<string | null>(null);
	const action = useMutation({
		mutationFn: async (what: "run" | "rotate") => {
			if (what === "run") await runNow({ data: { slug }, headers: headers() });
			if (what === "rotate")
				await rotateTunnel({ data: { slug }, headers: headers() });
			return what;
		},
		onSuccess: (what) =>
			setQueued(what === "run" ? "Apply queued." : "Rotation queued."),
	});

	if (page.isPending)
		return <p className="text-muted-foreground">Loading...</p>;
	if (page.isError) return <ErrorNote error={page.error} />;
	const { site, plan, enroll, history, photo } = page.data;
	const status = site?.status;
	const boot = events.data?.ok ? events.data : null;
	const now = new Date();
	const progress = installProgress(boot?.events ?? null, now);
	const stage = siteStage({
		now,
		plan,
		enroll,
		entry: boot?.entry ?? null,
		events: boot?.events ?? null,
		status: status ?? null,
		polledAt: site?.polledAt ?? null,
	});
	const locked = stage.locked ? (
		<LockedNotice events={boot?.events ?? null} />
	) : null;
	const header = (
		<div className="flex flex-wrap items-baseline gap-3">
			<Link to="/" className="text-sm text-muted-foreground underline">
				Fleet
			</Link>
			<h2 className="text-lg font-semibold" data-testid="site-slug">
				{slug}
			</h2>
		</div>
	);
	const renameNotice = (
		<RenameNotice
			slug={slug}
			rename={rename}
			follow={follow}
			hasStatus={status !== undefined}
		/>
	);
	// The old slug of a renamed Site needs no "No Site" text: the notice says
	// where it went. A rename that changed nothing went nowhere.
	const renamedAway =
		rename?.from === slug &&
		rename.state !== "queued" &&
		(rename.state !== "failed" || rename.unfinished);

	if (!status && !plan)
		return (
			<main className="flex flex-col gap-4">
				{header}
				{renameNotice}
				{renamedAway || rename?.to === slug ? null : (
					<p className="text-sm text-muted-foreground" data-testid="no-site">
						No Site {slug} in the fleet. A Site shows here once it is planned or
						enrolled; a Box enrolled from the command line shows after the next
						status poll, within 10 minutes.
					</p>
				)}
				<RequestList history={history} />
			</main>
		);

	if (!status && plan)
		return (
			<main className="flex flex-col gap-4">
				{header}
				{renameNotice}
				<Progress stage={stage} progress={progress} />
				{locked}
				{stage.locked ? <RecoveryKey slug={slug} /> : null}
				<PlanSection plan={plan} />
				<SitePhotoCard slug={slug} version={photo} />
				<RequestList history={history} />
			</main>
		);

	return (
		<main className="flex flex-col gap-4">
			{header}

			{renameNotice}

			<Progress stage={stage} progress={progress} />

			{locked}

			<Section title="Status">
				<BoxWarnings run={status?.run ?? null} />
				{status ? (
					<dl className="grid grid-cols-[max-content_1fr] gap-x-6 gap-y-1.5 text-sm">
						<dt className="text-muted-foreground">Service tag</dt>
						<dd className="font-mono">{status.serial}</dd>
						<dt className="text-muted-foreground">VPN</dt>
						<dd className="flex items-center gap-2">
							<Online online={status.online} />
							<span className="text-muted-foreground">
								last seen <When iso={status.last_seen} />
							</span>
						</dd>
						<dt className="text-muted-foreground">Last apply</dt>
						<dd>
							<RunResult run={status.run} />
						</dd>
						<dt className="text-muted-foreground">Release</dt>
						<dd className="font-mono" title={status.run?.release ?? ""}>
							{shortRelease(status.run?.release) || "none"}
						</dd>
						<dt className="text-muted-foreground">HA version</dt>
						<dd>{status.run?.ha_version ?? "unknown"}</dd>
						{status.error ? (
							<>
								<dt className="text-muted-foreground">Status error</dt>
								<dd className="text-destructive">{status.error}</dd>
							</>
						) : null}
					</dl>
				) : (
					<p className="text-sm text-muted-foreground">
						No status yet. The worker polls every 10 minutes.
					</p>
				)}
				<div className="flex flex-wrap gap-2">
					<Button
						onClick={() => action.mutate("run")}
						disabled={action.isPending}
						title={APPLY_HINT}
					>
						Apply config now
					</Button>
					<Button
						variant="outline"
						onClick={() => action.mutate("rotate")}
						disabled={action.isPending}
					>
						Rotate tunnel
					</Button>
				</div>
				<p className="text-xs text-muted-foreground">{APPLY_HINT}</p>
				{queued ? (
					<output className="text-sm text-muted-foreground">{queued}</output>
				) : null}
				<ErrorNote error={action.error} />
			</Section>

			{status ? <ResetSection slug={slug} online={status.online} /> : null}

			<SitePhotoCard slug={slug} version={photo} />

			{status ? <DomainCard slug={slug} status={status} /> : null}

			<BoxGuardAndHistory slug={slug} />

			<Logins slug={slug} />

			<RecoveryKey slug={slug} />

			<Section title="Enrollment events">
				{events.isPending ? (
					<p className="text-sm text-muted-foreground">Loading...</p>
				) : events.isError ? (
					<ErrorNote error={events.error} />
				) : !events.data.ok ? (
					<p className="text-sm text-muted-foreground">{events.data.reason}</p>
				) : events.data.events.length === 0 ? (
					<p className="text-sm text-muted-foreground">No events.</p>
				) : (
					<ul className="flex flex-col gap-1 text-sm">
						{events.data.events.map((event) => (
							<li key={event.id} className="flex flex-wrap gap-3">
								<span className="w-28 text-muted-foreground">
									<When iso={event.at} />
								</span>
								<span className="font-medium">{event.kind}</span>
								{event.detail ? (
									<span className="text-muted-foreground" title={event.detail}>
										{event.detail.split("\n", 1)[0]}
									</span>
								) : null}
							</li>
						))}
					</ul>
				)}
			</Section>

			<RequestList history={history} />

			<RenameCard slug={slug} rename={rename} follow={follow} />

			<RemoveSite slug={slug} />
		</main>
	);
}

/** Where the Box is reached, and a move to its own domain or back to the fleet default. */
function DomainCard({ slug, status }: { slug: string; status: SiteStatus }) {
	const domains = useQuery({
		queryKey: fleetKeys.domains,
		queryFn: () => getDomains(),
	});
	return (
		<Section title="Domain">
			<dl className="grid grid-cols-[max-content_1fr] gap-x-6 gap-y-1.5 text-sm">
				<dt className="text-muted-foreground">Hostname</dt>
				<dd data-testid="box-hostname">{status.hostname || "none yet"}</dd>
				<dt className="text-muted-foreground">Follows</dt>
				<dd data-testid="box-follows">
					{status.follows_default ? "the fleet default" : "its own domain"}
				</dd>
			</dl>
			{domains.isPending ? (
				<p className="text-sm text-muted-foreground">Loading...</p>
			) : domains.isError ? (
				<ErrorNote error={domains.error} />
			) : domains.data === null ? (
				<p className="text-sm text-muted-foreground" data-testid="not-loaded">
					The domain list is not loaded yet. The worker reads it from Cloudflare
					within 10 minutes.
				</p>
			) : (
				<MoveBox slug={slug} status={status} list={domains.data} />
			)}
		</Section>
	);
}

function MoveBox({
	slug,
	status,
	list,
}: {
	slug: string;
	status: SiteStatus;
	list: DomainListView;
}) {
	const current: DomainChoice | null = status.follows_default
		? null
		: { domain: status.domain, host_prefix: status.host_prefix };
	const [pick, setPick] = useState<DomainChoice | null>(current);
	const queryClient = useQueryClient();
	const move = useMutation({
		mutationFn: () =>
			setSiteDomain({
				data: { slug, own_domain: pick },
				headers: headers(),
			}),
		// Realtime skips the tab that queued it, so refetch here.
		onSuccess: () =>
			queryClient.invalidateQueries({ queryKey: fleetKeys.site(slug) }),
	});
	const allowed = canMoveBox(pick, list.available, status);

	if (move.isSuccess) return <Queued text="Move queued." />;

	return (
		<form
			className="flex max-w-xl flex-col gap-3"
			data-testid="move-box"
			onSubmit={(e) => {
				e.preventDefault();
				if (allowed) move.mutate();
			}}
		>
			<BoxDomainFields
				value={pick}
				onChange={setPick}
				available={list.available}
				fleetDefault={list.default}
				slug={slug}
				current={current}
			/>
			<p className="text-sm text-muted-foreground">
				Only this Box moves. It gets a new tunnel, and its old address works
				until the new one answers.
			</p>
			<Button
				type="submit"
				className="self-start"
				disabled={!allowed || move.isPending}
			>
				Move this Box
			</Button>
			<ErrorNote error={move.error} />
		</form>
	);
}

type LoginsAnswer = Awaited<ReturnType<typeof showLogins>>;

function Logins({ slug }: { slug: string }) {
	const [answer, setAnswer] = useState<LoginsAnswer | null>(null);
	const reveal = useMutation({
		mutationFn: () =>
			showLogins({
				data: { slug, returnTo: `/sites/${slug}` },
				headers: headers(),
			}),
		onSuccess: setAnswer,
	});
	return (
		<Section
			title="Logins"
			actions={
				<Button
					variant="outline"
					size="sm"
					onClick={() => reveal.mutate()}
					disabled={reveal.isPending}
				>
					Show logins
				</Button>
			}
		>
			<p className="text-sm text-muted-foreground">
				The Site's HA admin login, its Installer login, the Box's console login,
				and the Site's backup store login and backup key. Showing them needs a
				sign-in within the last 10 minutes, and each time is recorded.
			</p>
			<ErrorNote error={reveal.error} />
			{answer?.kind === "sign-in-again" ? (
				<p className="text-sm" data-testid="sign-in-again">
					Your sign-in is older than 10 minutes.{" "}
					<a href={answer.url} className="underline">
						Sign in again
					</a>{" "}
					to see the logins.
				</p>
			) : answer?.kind === "unavailable" ? (
				<p className="text-sm text-muted-foreground">{answer.reason}</p>
			) : answer?.kind === "done" ? (
				<div className="grid gap-3 sm:grid-cols-2" data-testid="logins">
					{answer.logins.map((login) => (
						<div
							key={login.label}
							className="flex flex-col gap-1 rounded-md border p-3 text-sm"
						>
							<span className="font-medium">{login.label}</span>
							<span>
								<span className="text-muted-foreground">User </span>
								<code>{login.username}</code>
							</span>
							<span>
								<span className="text-muted-foreground">Password </span>
								<code className="break-all">{login.password}</code>
							</span>
						</div>
					))}
					{answer.console ? (
						<div
							className="flex flex-col gap-1 rounded-md border p-3 text-sm"
							data-testid="console-login"
						>
							<span className="font-medium">Console</span>
							<span>
								<span className="text-muted-foreground">User </span>
								<code>{answer.console.username}</code>
							</span>
							<span>
								<span className="text-muted-foreground">Password </span>
								<code className="break-all">{answer.console.password}</code>
							</span>
							<span className="text-xs text-muted-foreground">
								The Box's own login, with a keyboard and screen on the Box. SSH
								does not take it.
							</span>
						</div>
					) : null}
					{answer.store ? (
						<div
							className="flex flex-col gap-1 rounded-md border p-3 text-sm sm:col-span-2"
							data-testid="store-login"
						>
							<span className="font-medium">Backup store</span>
							<span>
								<span className="text-muted-foreground">URL </span>
								<code className="break-all">{answer.store.url}</code>
								<span className="text-muted-foreground">
									{" "}
									with backup path <code>/</code>
								</span>
							</span>
							<span>
								<span className="text-muted-foreground">User </span>
								<code>{answer.store.username}</code>
							</span>
							<span>
								<span className="text-muted-foreground">Password </span>
								<code className="break-all">{answer.store.password}</code>
							</span>
							<span>
								<span className="text-muted-foreground">Backup key </span>
								<code className="break-all">{answer.store.key}</code>
							</span>
							<span className="text-xs text-muted-foreground">
								{BACKUP_SETTINGS} {STORE_SETUP_HINT}
							</span>
						</div>
					) : (
						<p
							className="text-xs text-muted-foreground sm:col-span-2"
							data-testid="no-store-login"
						>
							No backup store login for this Site yet.
						</p>
					)}
					<p className="text-xs text-muted-foreground sm:col-span-2">
						Home Assistant at https://{answer.hostname}
					</p>
				</div>
			) : null}
		</Section>
	);
}

/** Why the Box is Locked: the parts of the Boot chain its report named, and what to do. */
function LockedNotice({
	events,
}: {
	events: Parameters<typeof lockedReport>[0];
}) {
	const report = lockedReport(events);
	return (
		<Section title="Locked">
			<div className="flex flex-col gap-2 text-sm" data-testid="locked">
				<p>
					The Box's disk did not unlock by itself, because its Boot chain
					changed
					{report ? (
						<>
							{" "}
							(reported <When iso={report.at} />)
						</>
					) : null}
					.
				</p>
				{report?.pcrs?.length ? (
					<>
						<p className="text-muted-foreground">What changed:</p>
						<ul className="list-disc pl-5">
							{report.pcrs.map((pcr) => (
								<li key={pcr}>
									PCR {pcr}: {PCR_MEANINGS[pcr] ?? "another part of the boot"}
								</li>
							))}
						</ul>
					</>
				) : (
					<p className="text-muted-foreground">
						The Box could not tell which part changed.
					</p>
				)}
				<p className="font-medium">
					Reveal the Recovery key below and give it to the person at the Box.
					They type it when the Box asks for it; the Box then Reseals by itself.
				</p>
			</div>
		</Section>
	);
}

type RecoveryAnswer = Awaited<ReturnType<typeof showRecoveryKey>>;

/** The Recovery key of the Box's current Service tag, for a person at a Locked Box. */
function RecoveryKey({ slug }: { slug: string }) {
	const [answer, setAnswer] = useState<RecoveryAnswer | null>(null);
	const reveal = useMutation({
		mutationFn: () =>
			showRecoveryKey({
				data: { slug, returnTo: `/sites/${slug}` },
				headers: headers(),
			}),
		onSuccess: setAnswer,
	});
	return (
		<Section
			title="Recovery key"
			actions={
				<Button
					variant="outline"
					size="sm"
					onClick={() => reveal.mutate()}
					disabled={reveal.isPending}
				>
					Show Recovery key
				</Button>
			}
		>
			<p className="text-sm text-muted-foreground">
				The key a person types at the Box when it is Locked, for Recovery.
				Showing it needs a sign-in within the last 10 minutes, and each time is
				recorded.
			</p>
			<ErrorNote error={reveal.error} />
			{answer?.kind === "sign-in-again" ? (
				<p className="text-sm" data-testid="recovery-sign-in-again">
					Your sign-in is older than 10 minutes.{" "}
					<a href={answer.url} className="underline">
						Sign in again
					</a>{" "}
					to see the Recovery key.
				</p>
			) : answer?.kind === "unavailable" ? (
				<p
					className="text-sm text-muted-foreground"
					data-testid="recovery-unavailable"
				>
					{answer.reason}
				</p>
			) : answer?.kind === "done" ? (
				<div
					className="flex flex-col gap-1 rounded-md border p-3 text-sm"
					data-testid="recovery-key"
				>
					<span className="text-muted-foreground">
						For Service tag{" "}
						<span className="font-mono">{answer.serviceTag}</span>
					</span>
					<code className="break-all text-base font-semibold">
						{answer.key}
					</code>
				</div>
			) : null}
		</Section>
	);
}

function RemoveSite({ slug }: { slug: string }) {
	const [typed, setTyped] = useState("");
	const remove = useMutation({
		mutationFn: () =>
			removeSite({ data: { slug, confirm: typed }, headers: headers() }),
	});
	return (
		<Section title="Remove this Site">
			<p className="text-sm">
				<strong>Power the Box off first.</strong> Removal deletes the Site's
				tunnel, VPN access, secrets and site repo. It is refused while the Box
				is online on the VPN. To bring the Site back, enroll it again.
			</p>
			<div className="flex flex-wrap items-center gap-2">
				<Input
					aria-label="Type the slug to confirm"
					placeholder={`Type ${slug} to confirm`}
					value={typed}
					onChange={(event) => setTyped(event.target.value)}
					className="max-w-xs"
				/>
				<Button
					variant="destructive"
					disabled={typed !== slug || remove.isPending || remove.isSuccess}
					onClick={() => remove.mutate()}
				>
					Remove {slug}
				</Button>
			</div>
			{remove.isSuccess ? (
				<output className="text-sm text-muted-foreground">
					Removal queued. Follow it in History.
				</output>
			) : null}
			<ErrorNote error={remove.error} />
		</Section>
	);
}

type History = Awaited<ReturnType<typeof getSitePage>>["history"];

/** Both slugs of a rename Request: the Site's history keeps them (rename.recorded). */
function RenameSlugs({ request }: { request: History[number] }) {
	const pair = renamePair(request);
	if (pair === null) return null;
	return (
		<span data-testid="rename-slugs">
			{pair.from} to {pair.to}
		</span>
	);
}

function RequestList({ history }: { history: History }) {
	return (
		<Section title="Requests">
			{history.length === 0 ? (
				<p className="text-sm text-muted-foreground">None yet.</p>
			) : (
				<ul className="flex flex-col gap-1 text-sm">
					{history.map((r) => (
						<li key={r.id} className="flex flex-wrap items-center gap-3">
							<span className="w-28 text-muted-foreground">
								<When iso={r.createdAt} />
							</span>
							<span className="font-medium">{kindLabel(r.kind)}</span>
							<RenameSlugs request={r} />
							<RequestStateBadge state={r.state} />
							<span className="text-muted-foreground">{r.requestedBy}</span>
						</li>
					))}
				</ul>
			)}
			<Link to="/history" className="text-sm underline">
				All Requests and their output
			</Link>
		</Section>
	);
}

/** The Site's six steps, each with its time, and what happens now. */
function Progress({
	stage,
	progress,
}: {
	stage: Stage;
	progress: InstallProgress | null;
}) {
	return (
		<Section
			title="Progress"
			actions={
				<Link to="/how" className="text-sm text-muted-foreground underline">
					How it works
				</Link>
			}
		>
			{progress ? <InstallBar progress={progress} /> : null}
			<Timeline stage={stage} />
		</Section>
	);
}

/** A planned Site: pick its profile, type the Service tag to enroll it, or forget the plan. */
function PlanSection({ plan }: { plan: PlanView }) {
	const [tag, setTag] = useState("");
	const [picked, setPicked] = useState<string | null>(null);
	const profiles = useQuery({
		queryKey: fleetKeys.profiles,
		queryFn: () => getProfiles(),
		enabled: plan.serviceTag === null,
	});
	const profileList = profiles.data?.ok ? profiles.data.profiles : [];
	// The plan's own profile while the fleet repo still has it.
	const profile = preselectProfile(profileList, picked ?? plan.profile);
	const [error, setError] = useState<string | null>(null);
	// The realtime event skips the tab that caused it, so this tab refetches here.
	const queryClient = useQueryClient();
	const refetch = () =>
		Promise.all([
			queryClient.invalidateQueries({ queryKey: fleetKeys.sites }),
			queryClient.invalidateQueries({ queryKey: fleetKeys.events(plan.slug) }),
		]);
	const enroll = useMutation({
		mutationFn: (serviceTag: string) =>
			enrollPlanned({
				data: { slug: plan.slug, service_tag: serviceTag, profile },
				headers: headers(),
			}),
		onSuccess: () => {
			setTag("");
			return refetch();
		},
	});
	const navigate = useNavigate();
	const drop = useMutation({
		mutationFn: () =>
			dropPlan({ data: { slug: plan.slug }, headers: headers() }),
		onSuccess: async () => {
			await queryClient.invalidateQueries({ queryKey: fleetKeys.sites });
			await navigate({ to: "/" });
		},
	});

	function submit(event: React.FormEvent) {
		event.preventDefault();
		const parsed = enrollInput.shape.service_tag.safeParse(tag);
		if (!parsed.success) {
			setError(parsed.error.issues[0]?.message ?? "not a Service tag");
			return;
		}
		setError(null);
		enroll.mutate(parsed.data);
	}

	return (
		<Section title={plan.serviceTag ? "Enrollment" : "Planned Site"}>
			<dl className="grid grid-cols-[max-content_1fr] gap-x-6 gap-y-1.5 text-sm">
				<dt className="text-muted-foreground">Service tag</dt>
				<dd className="font-mono">{plan.serviceTag ?? "not yet"}</dd>
				<dt className="text-muted-foreground">Profile</dt>
				<dd>{plan.profile}</dd>
				<dt className="text-muted-foreground">Location</dt>
				<dd>{plan.location || "none"}</dd>
				<dt className="text-muted-foreground">Time zone</dt>
				<dd>{plan.timezone}</dd>
				<dt className="text-muted-foreground">Domain</dt>
				<dd data-testid="plan-domain">
					{plan.ownDomain
						? `${hostname(plan.ownDomain, plan.slug)}, its own domain`
						: "Fleet default"}
				</dd>
				<dt className="text-muted-foreground">Planned by</dt>
				<dd>
					{plan.createdBy}, <When iso={plan.createdAt} />
				</dd>
			</dl>
			{plan.serviceTag ? null : (
				<form className="flex flex-col gap-3" onSubmit={submit} noValidate>
					<div className="max-w-xs">
						<ProfileField
							list={profiles.data}
							value={profile}
							onChange={setPicked}
						/>
					</div>
					<div className="flex flex-wrap items-end gap-2">
						<label
							className="flex flex-col gap-1 text-sm"
							htmlFor="service_tag"
						>
							Service tag from the label
							<Input
								id="service_tag"
								value={tag}
								onChange={(e) => {
									setTag(e.target.value);
									setError(null);
								}}
								className="w-48 font-mono"
								aria-invalid={error ? true : undefined}
							/>
						</label>
						<Button
							type="submit"
							disabled={enroll.isPending || profileList.length === 0}
						>
							Enroll
						</Button>
					</div>
				</form>
			)}
			{error ? <p className="text-sm text-destructive">{error}</p> : null}
			{enroll.isSuccess ? (
				<output
					className="text-sm text-muted-foreground"
					data-testid="plan-enroll-queued"
				>
					Enroll queued.
				</output>
			) : null}
			<ErrorNote error={enroll.error} />
			{plan.serviceTag ? null : (
				<div>
					<Button
						variant="outline"
						size="sm"
						onClick={() => drop.mutate()}
						disabled={drop.isPending || drop.isSuccess}
					>
						Delete this plan
					</Button>
					<ErrorNote error={drop.error} />
				</div>
			)}
		</Section>
	);
}
