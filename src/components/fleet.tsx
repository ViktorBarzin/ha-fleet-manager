/** Small pieces the fleet pages share. Client-safe. */
import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";

import { boxWarnings, type RequestState, type RunStatus } from "#/lib/fleet";
import { cn } from "#/lib/utils";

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

const tone = {
	good: "bg-emerald-100 text-emerald-900 dark:bg-emerald-950 dark:text-emerald-200",
	bad: "bg-red-100 text-red-900 dark:bg-red-950 dark:text-red-200",
	busy: "bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-200",
	quiet: "bg-muted text-muted-foreground",
} as const;

export function Badge({
	kind,
	children,
	testId,
}: {
	kind: keyof typeof tone;
	children: ReactNode;
	testId?: string;
}) {
	return (
		<span
			data-testid={testId}
			className={cn(
				"inline-flex items-center rounded px-1.5 py-0.5 text-xs font-medium",
				tone[kind],
			)}
		>
			{children}
		</span>
	);
}

export function Online({ online }: { online: boolean }) {
	return online ? (
		<Badge kind="good">online</Badge>
	) : (
		<Badge kind="quiet">offline</Badge>
	);
}

export function RunResult({ run }: { run: RunStatus | null }) {
	if (!run)
		return <span className="text-muted-foreground">not applied yet</span>;
	const kind =
		run.result === "ok" ? "good" : run.result === "failed" ? "bad" : "quiet";
	return (
		<span className="flex flex-wrap items-center gap-1.5">
			<Badge kind={kind}>{run.result}</Badge>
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
		<Badge kind={kind} testId="request-state">
			{state}
		</Badge>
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
		<section className="flex flex-col gap-3 rounded-lg border p-4">
			<div className="flex flex-wrap items-center justify-between gap-2">
				<h2 className="text-base font-semibold">{title}</h2>
				{actions}
			</div>
			{children}
		</section>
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
export function Field({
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
		<div className="flex flex-col gap-1 text-sm">
			<label htmlFor={id} className="font-medium">
				{label}
			</label>
			{children}
			{hint ? (
				<span className="text-xs text-muted-foreground">{hint}</span>
			) : null}
			{error ? (
				<span className="text-xs text-destructive" data-testid={`${id}-error`}>
					{error}
				</span>
			) : null}
		</div>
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
				<Badge key={warning} kind="bad" testId="box-warning">
					{warning}
				</Badge>
			))}
		</span>
	);
}
