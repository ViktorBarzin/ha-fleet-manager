/** Small pieces the fleet pages share. Client-safe. */
import { Link } from "@tanstack/react-router";
import {
	Badge,
	Card,
	CardAction,
	CardContent,
	CardHeader,
	CardTitle,
	Field,
	FieldDescription,
	FieldLabel,
} from "@viktorbarzin/ui";
import type { ReactNode } from "react";
import { boxWarnings, type RequestState, type RunStatus } from "#/lib/fleet";

/** "3 min ago", "2 h ago", "4 days ago"; empty for null. */
export function ago(iso: string | null | undefined, now = Date.now()): string {
	if (!iso) return "";
	const ms = now - new Date(iso).getTime();
	if (Number.isNaN(ms)) return "";
	const minutes = Math.round(ms / 60_000);
	if (minutes < 1) return "just now";
	if (minutes < 60) return `${minutes} min ago`;
	const hours = Math.round(minutes / 60);
	if (hours < 48) return `${hours} h ago`;
	return `${Math.round(hours / 24)} days ago`;
}

export function When({ iso }: { iso: string | null | undefined }) {
	if (!iso) return <span className="text-muted-foreground">never</span>;
	return (
		<time
			dateTime={iso}
			title={new Date(iso).toLocaleString()}
			suppressHydrationWarning
		>
			{ago(iso)}
		</time>
	);
}

/** The fleet's state colours (src/theme.css) on the library's Badge. */
const tone = {
	good: "bg-ok/15 text-ok",
	bad: "bg-destructive/10 text-destructive dark:bg-destructive/20",
	busy: "bg-busy/15 text-busy",
	quiet: "bg-muted text-muted-foreground",
} as const;

export function StatusBadge({
	kind,
	children,
	testId,
}: {
	kind: keyof typeof tone;
	children: ReactNode;
	testId?: string;
}) {
	return (
		<Badge data-testid={testId} className={tone[kind]}>
			{children}
		</Badge>
	);
}

export function Online({ online }: { online: boolean }) {
	return online ? (
		<StatusBadge kind="good">online</StatusBadge>
	) : (
		<StatusBadge kind="quiet">offline</StatusBadge>
	);
}

export function RunResult({ run }: { run: RunStatus | null }) {
	if (!run)
		return <span className="text-muted-foreground">not applied yet</span>;
	const kind =
		run.result === "ok" ? "good" : run.result === "failed" ? "bad" : "quiet";
	return (
		<span className="flex flex-wrap items-center gap-1.5">
			<StatusBadge kind={kind}>{run.result}</StatusBadge>
			<When iso={run.finished_at} />
		</span>
	);
}

export function RequestStateBadge({ state }: { state: RequestState }) {
	const kind =
		state === "done"
			? "good"
			: state === "failed"
				? "bad"
				: state === "running"
					? "busy"
					: "quiet";
	return (
		<StatusBadge kind={kind} testId="request-state">
			{state}
		</StatusBadge>
	);
}

export function Section({
	title,
	children,
	actions,
}: {
	title: string;
	children: ReactNode;
	actions?: ReactNode;
}) {
	return (
		<Card>
			<CardHeader>
				<CardTitle>
					<h2>{title}</h2>
				</CardTitle>
				{actions ? <CardAction>{actions}</CardAction> : null}
			</CardHeader>
			<CardContent className="flex flex-col gap-3">{children}</CardContent>
		</Card>
	);
}

export function ErrorNote({ error }: { error: unknown }) {
	if (!error) return null;
	const message = error instanceof Error ? error.message : String(error);
	return (
		<p role="alert" className="text-sm text-destructive">
			{message}
		</p>
	);
}

/** One labelled form field with its error; the child control carries `id`. */
export function FormField({
	id,
	label,
	hint,
	error,
	children,
}: {
	id: string;
	label: string;
	hint?: string;
	error?: string | undefined;
	children: ReactNode;
}) {
	return (
		<Field className="gap-1.5" data-invalid={error ? true : undefined}>
			<FieldLabel htmlFor={id}>{label}</FieldLabel>
			{children}
			{hint ? <FieldDescription>{hint}</FieldDescription> : null}
			{error ? (
				<span className="text-sm text-destructive" data-testid={`${id}-error`}>
					{error}
				</span>
			) : null}
		</Field>
	);
}

/** A Request was queued: where to follow it. */
export function Queued({ text }: { text: string }) {
	return (
		<output className="text-sm text-muted-foreground" data-testid="queued">
			{text} Follow it in{" "}
			<Link to="/history" className="underline">
				History
			</Link>
			.
		</output>
	);
}

/** "Secure Boot is off", "Disk not encrypted": only for an explicit false in the last Run. */
export function BoxWarnings({ run }: { run: RunStatus | null }) {
	const warnings = boxWarnings(run);
	if (warnings.length === 0) return null;
	return (
		<span className="flex flex-wrap gap-1">
			{warnings.map((warning) => (
				<StatusBadge key={warning} kind="bad" testId="box-warning">
					{warning}
				</StatusBadge>
			))}
		</span>
	);
}
