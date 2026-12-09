import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { CLIENT_ID_HEADER, clientId } from "@viktorbarzin/realtime/client";
import { useState } from "react";

import {
	ErrorNote,
	Online,
	RequestStateBadge,
	RunResult,
	Section,
	When,
} from "#/components/fleet";
import { Timeline } from "#/components/stages";
import { Button } from "#/components/ui/button";
import { Input } from "#/components/ui/input";
import {
	enrollInput,
	KIND_LABELS,
	type PlanView,
	shortRelease,
	siteHostname,
} from "#/lib/fleet";
import { fleetKeys } from "#/lib/query-keys";
import { type Stage, siteStage } from "#/lib/stages";
import {
	dropPlan,
	enrollPlanned,
	getSiteEvents,
	getSitePage,
	moveSite,
	removeSite,
	rotateTunnel,
	runNow,
	showLogins,
} from "#/server/fleet.functions";

/** One Site: its status, actions, logins, enrollment events and Requests. */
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
		// The boot server has no push, so an install in progress moves on a poll.
		refetchInterval: 30_000,
	});
	const [queued, setQueued] = useState<string | null>(null);
	const action = useMutation({
		mutationFn: async (what: "run" | "rotate" | "move") => {
			if (what === "run") await runNow({ data: { slug }, headers: headers() });
			if (what === "rotate")
				await rotateTunnel({ data: { slug }, headers: headers() });
			if (what === "move") {
				const domain = next?.domain;
				if (!domain) throw new Error("there is no next Connection");
				await moveSite({ data: { slug, domain }, headers: headers() });
			}
			return what;
		},
		onSuccess: (what) =>
			setQueued(
				what === "run"
					? "Run queued."
					: what === "rotate"
						? "Rotation queued."
						: "Move queued.",
			),
	});

	if (page.isPending)
		return <p className="text-muted-foreground">Loading...</p>;
	if (page.isError) return <ErrorNote error={page.error} />;
	const { site, plan, enroll, history, connections } = page.data;
	const next = connections.find((c) => c.state === "next");
	const status = site?.status;
	const boot = events.data?.ok ? events.data : null;
	const stage = siteStage({
		now: new Date(),
		plan,
		enroll,
		entry: boot?.entry ?? null,
		events: boot?.events ?? null,
		status: status ?? null,
	});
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

	if (!status && !plan)
		return (
			<main className="flex flex-col gap-4">
				{header}
				<p className="text-sm text-muted-foreground" data-testid="no-site">
					No Site {slug} in the fleet. A Site shows here once it is planned or
					enrolled; a Box enrolled from the command line shows after the next
					status poll, within 10 minutes.
				</p>
				<RequestList history={history} />
			</main>
		);

	if (!status && plan)
		return (
			<main className="flex flex-col gap-4">
				{header}
				<Progress stage={stage} />
				<PlanSection plan={plan} />
				<RequestList history={history} />
			</main>
		);

	return (
		<main className="flex flex-col gap-4">
			{header}

			<Progress stage={stage} />

			<Section title="Status">
				{status ? (
					<dl className="grid grid-cols-[max-content_1fr] gap-x-6 gap-y-1.5 text-sm">
						<dt className="text-muted-foreground">Service tag</dt>
						<dd className="font-mono">{status.serial}</dd>
						<dt className="text-muted-foreground">Hostname</dt>
						<dd>{status.hostname}</dd>
						<dt className="text-muted-foreground">Connection</dt>
						<dd>{status.connection}</dd>
						<dt className="text-muted-foreground">VPN</dt>
						<dd className="flex items-center gap-2">
							<Online online={status.online} />
							<span className="text-muted-foreground">
								last seen <When iso={status.last_seen} />
							</span>
						</dd>
						<dt className="text-muted-foreground">Last Run</dt>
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
					>
						Run now
					</Button>
					<Button
						variant="outline"
						onClick={() => action.mutate("rotate")}
						disabled={action.isPending}
					>
						Rotate tunnel
					</Button>
					<Button
						variant="outline"
						onClick={() => action.mutate("move")}
						disabled={action.isPending || !next}
						title={
							next
								? `Move to ${siteHostname(next, slug)}`
								: "Save a next Connection first"
						}
					>
						{next ? `Move to ${siteHostname(next, slug)}` : "Move"}
					</Button>
				</div>
				{queued ? (
					<output className="text-sm text-muted-foreground">{queued}</output>
				) : null}
				<ErrorNote error={action.error} />
			</Section>

			<Logins slug={slug} />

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
									<span className="text-muted-foreground">{event.detail}</span>
								) : null}
							</li>
						))}
					</ul>
				)}
			</Section>

			<RequestList history={history} />

			<RemoveSite slug={slug} />
		</main>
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
					{answer?.kind === "done" ? "Refresh codes" : "Show logins"}
				</Button>
			}
		>
			<p className="text-sm text-muted-foreground">
				The Site's HA admin login and its Installer login. Showing them needs a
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
							<span>
								<span className="text-muted-foreground">Code </span>
								<code className="text-base font-semibold">{login.code}</code>
								<span className="text-muted-foreground">
									{" "}
									for {login.secondsLeft} s
								</span>
							</span>
							<span>
								<span className="text-muted-foreground">TOTP key </span>
								<code className="break-all text-xs">{login.totpSecret}</code>
							</span>
						</div>
					))}
					<p className="text-xs text-muted-foreground sm:col-span-2">
						Home Assistant at https://{answer.hostname}
					</p>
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
							<span className="font-medium">{KIND_LABELS[r.kind]}</span>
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
function Progress({ stage }: { stage: Stage }) {
	return (
		<Section
			title="Progress"
			actions={
				<Link to="/how" className="text-sm text-muted-foreground underline">
					How it works
				</Link>
			}
		>
			<Timeline stage={stage} />
		</Section>
	);
}

/** A planned Site: type the Service tag to enroll it, or forget the plan. */
function PlanSection({ plan }: { plan: PlanView }) {
	const [tag, setTag] = useState("");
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
				data: { slug: plan.slug, service_tag: serviceTag },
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
				<dt className="text-muted-foreground">Planned by</dt>
				<dd>
					{plan.createdBy}, <When iso={plan.createdAt} />
				</dd>
			</dl>
			{plan.serviceTag ? null : (
				<form
					className="flex flex-wrap items-end gap-2"
					onSubmit={submit}
					noValidate
				>
					<label className="flex flex-col gap-1 text-sm" htmlFor="service_tag">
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
					<Button type="submit" disabled={enroll.isPending}>
						Enroll
					</Button>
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
