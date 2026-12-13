import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
	createFileRoute,
	Link,
	useLocation,
	useNavigate,
} from "@tanstack/react-router";
import { CLIENT_ID_HEADER, clientId } from "@viktorbarzin/realtime/client";
import { useEffect, useState } from "react";

import {
	BlockedNow,
	History,
	NeverBlocked,
	useBoxHistory,
} from "#/components/box-history";
import { BoxDomainFields } from "#/components/domain-picker";
import {
	Badge,
	BoxWarnings,
	ErrorNote,
	Queued,
	RequestStateBadge,
	RunResult,
	Section,
	When,
} from "#/components/fleet";
import { ProfileField } from "#/components/profile-field";
import { ResetSection, useResetState } from "#/components/reset";
import { SitePhotoCard, SiteThumb } from "#/components/site-photo";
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
	boxWarnings,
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
import { type ResetAboveTabs, resetAboveTabs } from "#/lib/reset";
import {
	lockedReport,
	PCR_MEANINGS,
	type Stage,
	siteStage,
} from "#/lib/stages";
import { cn } from "#/lib/utils";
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

const TABS = [
	{ id: "overview", label: "Overview" },
	{ id: "activity", label: "Activity" },
	{ id: "settings", label: "Settings" },
] as const;
type Tab = (typeof TABS)[number]["id"];

/**
 * One Site (page.header, page.tabs): a header that says whether the Box is
 * fine and holds the everyday buttons, then three tabs. Overview shows what
 * needs attention and the latest events, Activity every event and Request,
 * Settings the rare changes. The tab is in the URL, so a link opens it.
 */
export const Route = createFileRoute("/_fleet/sites/$slug")({
	validateSearch: (search: Record<string, unknown>): { tab?: Tab } => {
		const tab = TABS.find((t) => t.id === search.tab)?.id;
		return tab === undefined || tab === "overview" ? {} : { tab };
	},
	component: SitePage,
});

const headers = () => ({ [CLIENT_ID_HEADER]: clientId() });

function SitePage() {
	const { slug } = Route.useParams();
	const tab = Route.useSearch().tab ?? "overview";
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
	const lastReset = useResetState(slug).data ?? null;

	if (page.isPending)
		return <p className="text-muted-foreground">Loading...</p>;
	if (page.isError) return <ErrorNote error={page.error} />;
	const { site, plan, enroll, history, photo } = page.data;
	const status = site?.status;
	const resetShown = resetAboveTabs(
		lastReset,
		status?.run?.result === "ok" ? status.run.finished_at : null,
	);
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
	const live = stage.steps.every((step) => step.done);
	const locked = stage.locked ? (
		<>
			<LockedNotice events={boot?.events ?? null} />
			<RecoveryKey slug={slug} />
		</>
	) : null;
	const back = (
		<Link to="/" className="self-start text-sm text-muted-foreground underline">
			Fleet
		</Link>
	);
	const title = (
		<h2 className="text-xl font-semibold" data-testid="site-slug">
			{slug}
		</h2>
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
				{back}
				{title}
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
				{back}
				<div className="flex items-center gap-3">
					<SiteThumb slug={slug} version={photo ?? undefined} />
					{title}
				</div>
				{renameNotice}
				<Progress stage={stage} progress={progress} />
				{locked}
				<PlanSection plan={plan} />
				<SitePhotoCard slug={slug} version={photo} />
				<RequestList history={history} />
			</main>
		);

	if (!status) return null;
	return (
		<main className="flex flex-col gap-4">
			{back}
			<SiteHeader
				slug={slug}
				status={status}
				stage={stage}
				reset={resetShown}
				photo={photo}
				title={title}
			/>
			{renameNotice}
			{locked}
			{/* Home Assistant is down while a Reset runs: show it before the tabs. */}
			{resetShown ? <ResetSection slug={slug} online={status.online} /> : null}

			<nav
				aria-label="Site sections"
				className="flex gap-1 border-b"
				data-testid="site-tabs"
			>
				{TABS.map((t) => (
					<Link
						key={t.id}
						to="/sites/$slug"
						params={{ slug }}
						search={t.id === "overview" ? {} : { tab: t.id }}
						aria-current={t.id === tab ? "page" : undefined}
						className={cn(
							"-mb-px border-b-2 px-3 py-2 text-sm font-medium",
							t.id === tab
								? "border-foreground"
								: "border-transparent text-muted-foreground hover:text-foreground",
						)}
					>
						{t.label}
					</Link>
				))}
			</nav>

			{tab === "overview" ? (
				<>
					{live && stage.log === null ? null : (
						<Progress stage={stage} progress={progress} />
					)}
					<GuardAndHistory
						slug={slug}
						part="overview"
						calm={
							stage.state === "done" &&
							resetShown === null &&
							!stage.locked &&
							boxWarnings(status.run).length === 0 &&
							!status.error
						}
					/>
				</>
			) : null}

			{tab === "activity" ? (
				<>
					<GuardAndHistory slug={slug} part="activity" />
					<RequestList history={history} limit={10} />
					<InstallLog events={events} />
				</>
			) : null}

			{tab === "settings" ? (
				<>
					<SitePhotoCard slug={slug} version={photo} />
					<DomainCard slug={slug} status={status} />
					<BoxCard status={status} />
					<GuardAndHistory slug={slug} part="settings" />
					<details className="group" data-testid="rarely-needed">
						<summary className="cursor-pointer rounded-lg border px-4 py-3 text-sm group-open:mb-4">
							<span className="font-semibold">Rarely needed</span>
							<span className="text-muted-foreground">
								: Recovery key, tunnel, Reset, Rename, Remove
							</span>
						</summary>
						<div className="flex flex-col gap-4">
							{stage.locked ? null : <RecoveryKey slug={slug} />}
							<TunnelCard slug={slug} />
							{resetShown ? null : (
								<ResetSection slug={slug} online={status.online} />
							)}
							<RenameCard slug={slug} rename={rename} follow={follow} />
							<RemoveSite slug={slug} online={status.online} />
						</div>
					</details>
				</>
			) : null}
		</main>
	);
}

/**
 * The top of an enrolled Site's page: its photo, name and address, one line
 * that says whether it is fine, its warnings, and the two everyday buttons.
 * Show logins opens the logins right here.
 */
function SiteHeader({
	slug,
	status,
	stage,
	reset,
	photo,
	title,
}: {
	slug: string;
	status: SiteStatus;
	stage: Stage;
	/** The phase of a Reset shown above the tabs: it says more than the Stage. */
	reset: ResetAboveTabs | null;
	photo: number | null;
	title: React.ReactNode;
}) {
	const [queued, setQueued] = useState(false);
	// The note and the disabled button last two minutes, then a second apply is allowed.
	useEffect(() => {
		if (!queued) return;
		const timer = setTimeout(() => setQueued(false), 120_000);
		return () => clearTimeout(timer);
	}, [queued]);
	const run = useMutation({
		mutationFn: () => runNow({ data: { slug }, headers: headers() }),
		onSuccess: () => setQueued(true),
	});
	// A fresh sign-in comes back to this tab.
	const here = useLocation({ select: (location) => location.href });
	const [logins, setLogins] = useState<LoginsAnswer | null>(null);
	const reveal = useMutation({
		mutationFn: () =>
			showLogins({
				data: { slug, returnTo: here },
				headers: headers(),
			}),
		onSuccess: setLogins,
	});
	return (
		<section
			className="relative flex flex-col gap-3 rounded-lg border p-4"
			data-testid="site-header"
		>
			<div className="flex items-start gap-3 sm:pr-72">
				{photo === null ? null : <SiteThumb slug={slug} version={photo} />}
				<div className="flex min-w-0 flex-col gap-1">
					{title}
					{status.hostname ? (
						<a
							href={`https://${status.hostname}`}
							target="_blank"
							rel="noreferrer"
							className="break-all text-sm underline"
							data-testid="site-address"
						>
							{status.hostname}
						</a>
					) : null}
				</div>
			</div>
			<div className="flex flex-col gap-1 text-sm" data-testid="site-health">
				<span className="flex flex-wrap items-center gap-2">
					{reset ? (
						<>
							<Badge kind={RESET_HEALTH[reset].tone} testId="stage-title">
								{RESET_HEALTH[reset].title}
							</Badge>
							<span>
								{RESET_HEALTH[reset].detail}
								{status.online ? "" : " The Box is offline."}
							</span>
						</>
					) : (
						<>
							<Badge kind={STAGE_TONE[stage.state]} testId="stage-title">
								{stage.title}
							</Badge>
							<span>{stage.detail}</span>
						</>
					)}
				</span>
				<span className="text-muted-foreground">
					Last seen <When iso={status.last_seen} />
					{status.run?.ha_version
						? `, Home Assistant ${status.run.ha_version}`
						: null}
				</span>
				<BoxWarnings run={status.run} />
				{status.error ? (
					<span className="text-destructive" data-testid="status-error">
						The last status check could not read the Box: {status.error}
					</span>
				) : null}
			</div>
			{/* Under the health line on a phone, top right on a wider screen. */}
			<div className="flex flex-wrap gap-2 sm:absolute sm:top-4 sm:right-4">
				<Button
					onClick={() => (logins ? setLogins(null) : reveal.mutate())}
					disabled={reveal.isPending}
					className="flex-1 sm:flex-none"
				>
					{logins ? "Hide logins" : "Show logins"}
				</Button>
				<Button
					variant="outline"
					onClick={() => run.mutate()}
					disabled={run.isPending || queued}
					title={APPLY_HINT}
					className="flex-1 sm:flex-none"
				>
					Apply config now
				</Button>
			</div>
			{queued ? (
				<output className="text-sm text-muted-foreground" data-testid="queued">
					{status.online
						? "Apply queued. The Box applies the config within a few minutes."
						: "Apply queued. The Box applies the config once it is back online."}{" "}
					<Link to="/history" className="underline">
						Follow it in History
					</Link>
					.
				</output>
			) : null}
			<ErrorNote error={run.error ?? reveal.error} />
			{logins ? <LoginsPanel answer={logins} /> : null}
		</section>
	);
}

/** The header's line while a Reset shows above the tabs. */
const RESET_HEALTH: Record<
	ResetAboveTabs,
	{ tone: "busy" | "bad"; title: string; detail: string }
> = {
	queued: {
		tone: "busy",
		title: "Reset queued",
		detail: "Home Assistant goes down when the Box starts the Reset.",
	},
	running: {
		tone: "busy",
		title: "Resetting",
		detail: "Home Assistant is down until the Reset finishes.",
	},
	stalled: {
		tone: "bad",
		title: "Reset gave no result",
		detail: "Home Assistant may be down. The Reset below says more.",
	},
	provision_failed: {
		tone: "bad",
		title: "Reset failed",
		detail: "Home Assistant may be down. The Reset below says more.",
	},
};

const STAGE_TONE = {
	done: "good",
	problem: "bad",
	working: "busy",
	waiting: "quiet",
} as const satisfies Record<Stage["state"], "good" | "bad" | "busy" | "quiet">;

/** The guard and history parts each tab shows, from one query. */
function GuardAndHistory({
	slug,
	part,
	calm = false,
}: {
	slug: string;
	part: "overview" | "activity" | "settings";
	/** The Site is Live with no Reset and no Lock: say so when nothing is blocked either. */
	calm?: boolean;
}) {
	const history = useBoxHistory(slug);
	if (history.isPending)
		return <p className="text-sm text-muted-foreground">Loading...</p>;
	if (history.isError) return <ErrorNote error={history.error} />;
	const view = history.data;
	if (part === "settings") return <NeverBlocked slug={slug} view={view} />;
	if (part === "activity")
		return <History events={view.events} polledAt={view.polledAt} />;
	const blocked = (view.blocked?.length ?? 0) > 0;
	return (
		<>
			{calm && !blocked ? (
				<p className="text-sm text-muted-foreground" data-testid="all-well">
					Nothing needs attention.
				</p>
			) : null}
			<BlockedNow slug={slug} view={view} />
			<History
				events={view.events}
				polledAt={view.polledAt}
				limit={5}
				more={
					view.events.length > 5 ? (
						<Link
							to="/sites/$slug"
							params={{ slug }}
							search={{ tab: "activity" }}
							className="text-sm underline"
						>
							All events
						</Link>
					) : null
				}
			/>
		</>
	);
}

/** The Box's facts the header does not show, for the Settings tab. */
function BoxCard({ status }: { status: SiteStatus }) {
	return (
		<Section title="Box">
			<dl className="grid grid-cols-[max-content_1fr] gap-x-6 gap-y-1.5 text-sm">
				<dt className="text-muted-foreground">Service tag</dt>
				<dd className="font-mono">{status.serial}</dd>
				<dt className="text-muted-foreground">Last apply</dt>
				<dd>
					<RunResult run={status.run} />
				</dd>
				<dt className="text-muted-foreground">Release</dt>
				<dd className="font-mono" title={status.run?.release ?? ""}>
					{shortRelease(status.run?.release) || "none"}
				</dd>
			</dl>
		</Section>
	);
}

/** The tunnel's Rotation: a new secret, needed only when the old one may have leaked. */
function TunnelCard({ slug }: { slug: string }) {
	const rotate = useMutation({
		mutationFn: () => rotateTunnel({ data: { slug }, headers: headers() }),
	});
	return (
		<Section
			title="Tunnel"
			actions={
				<Button
					variant="outline"
					size="sm"
					onClick={() => rotate.mutate()}
					disabled={rotate.isPending || rotate.isSuccess}
				>
					Rotate tunnel
				</Button>
			}
		>
			<p className="text-sm text-muted-foreground">
				Gives the Box's tunnel a new secret. Needed only when the old one may
				have leaked.
			</p>
			{rotate.isSuccess ? <Queued text="Rotation queued." /> : null}
			<ErrorNote error={rotate.error} />
		</Section>
	);
}

type EventsQuery = ReturnType<
	typeof useQuery<Awaited<ReturnType<typeof getSiteEvents>>>
>;

/** The boot server's raw events, closed by default: they matter when an install fails. */
function InstallLog({ events }: { events: EventsQuery }) {
	return (
		<details className="rounded-lg border p-4" data-testid="install-log">
			<summary className="cursor-pointer text-base font-semibold">
				Install log
			</summary>
			<div className="mt-3">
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
							<li key={event.id} className="flex flex-wrap gap-x-3">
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
			</div>
		</details>
	);
}

/** Where the Box is reached, and a move to its own domain or back to the fleet default. */
function DomainCard({ slug, status }: { slug: string; status: SiteStatus }) {
	const [open, setOpen] = useState(false);
	const domains = useQuery({
		queryKey: fleetKeys.domains,
		queryFn: () => getDomains(),
		enabled: open,
	});
	return (
		<Section
			title="Address"
			actions={
				open ? null : (
					<Button variant="outline" size="sm" onClick={() => setOpen(true)}>
						Change address
					</Button>
				)
			}
		>
			<p className="text-sm" data-testid="box-follows">
				{status.follows_default
					? "The Box follows the fleet default domain."
					: "The Box has its own domain."}
			</p>
			{!open ? null : domains.isPending ? (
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

/** What Show logins revealed: the logins, or why they are not shown. */
function LoginsPanel({ answer }: { answer: LoginsAnswer }) {
	return (
		<>
			{answer.kind === "done" ? (
				<p className="text-xs text-muted-foreground">Each view is recorded.</p>
			) : null}
			{answer.kind === "sign-in-again" ? (
				<p className="text-sm" data-testid="sign-in-again">
					Your sign-in is older than 10 minutes.{" "}
					<a href={answer.url} className="underline">
						Sign in again
					</a>{" "}
					to see the logins.
				</p>
			) : answer.kind === "unavailable" ? (
				<p className="text-sm text-muted-foreground">{answer.reason}</p>
			) : answer.kind === "done" ? (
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
				</div>
			) : null}
		</>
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
	const here = useLocation({ select: (location) => location.href });
	const [answer, setAnswer] = useState<RecoveryAnswer | null>(null);
	const reveal = useMutation({
		mutationFn: () =>
			showRecoveryKey({
				data: { slug, returnTo: here },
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
				The key a person types at the Box when it is Locked. Each view is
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

function RemoveSite({ slug, online }: { slug: string; online: boolean }) {
	const [open, setOpen] = useState(false);
	const [typed, setTyped] = useState("");
	const remove = useMutation({
		mutationFn: () =>
			removeSite({ data: { slug, confirm: typed }, headers: headers() }),
	});
	return (
		<Section
			title="Remove this Site"
			actions={
				open ? null : (
					<Button
						variant="outline"
						size="sm"
						disabled={online}
						onClick={() => setOpen(true)}
					>
						Remove
					</Button>
				)
			}
		>
			<p className="text-sm text-muted-foreground">
				{online
					? "Power the Box off first: removal is refused while the Box is online."
					: "Deletes the Site from the fleet."}
			</p>
			{open ? (
				<p className="text-sm">
					Removal deletes the Site's tunnel, VPN access, secrets and site repo.
					To bring the Site back, enroll it again.
				</p>
			) : null}
			{open ? (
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
			) : null}
			{remove.isSuccess ? <Queued text="Removal queued." /> : null}
			<ErrorNote error={remove.error} />
		</Section>
	);
}

type RequestHistory = Awaited<ReturnType<typeof getSitePage>>["history"];

/** Both slugs of a rename Request: the Site's history keeps them (rename.recorded). */
function RenameSlugs({ request }: { request: RequestHistory[number] }) {
	const pair = renamePair(request);
	if (pair === null) return null;
	return (
		<span data-testid="rename-slugs">
			{pair.from} to {pair.to}
		</span>
	);
}

function RequestList({
	history,
	limit,
}: {
	history: RequestHistory;
	limit?: number;
}) {
	return (
		<Section title="Requests">
			{history.length === 0 ? (
				<p className="text-sm text-muted-foreground">None yet.</p>
			) : (
				<ul className="flex flex-col gap-1 text-sm">
					{history.slice(0, limit).map((r) => (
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
