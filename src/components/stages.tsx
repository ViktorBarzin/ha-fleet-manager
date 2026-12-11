/** A Site's Stage: a badge for the Fleet list, a timeline for its page. Client-safe. */
import type { InstallProgress } from "#/lib/progress";
import type { Stage, StageState } from "#/lib/stages";
import { cn } from "#/lib/utils";
import { Badge, When } from "./fleet";

const BADGE: Record<StageState, "good" | "bad" | "busy" | "quiet"> = {
	done: "good",
	problem: "bad",
	working: "busy",
	waiting: "quiet",
};

const DOT: Record<StageState, string> = {
	done: "bg-emerald-500",
	problem: "bg-red-500",
	working: "bg-amber-500",
	waiting: "bg-sky-500",
};

/** Six marks, one per step: filled when done, coloured where the Site is now. */
export function StageBar({ stage }: { stage: Stage }) {
	return (
		<span
			className="flex gap-0.5"
			role="img"
			aria-label={`${stage.steps.filter((s) => s.done).length} of ${stage.steps.length} steps done`}
		>
			{stage.steps.map((step) => (
				<span
					key={step.id}
					title={step.label}
					className={cn(
						"h-1.5 w-4 rounded-full",
						step.done
							? "bg-emerald-500"
							: step.id === stage.step
								? DOT[stage.state]
								: "bg-muted",
					)}
				/>
			))}
		</span>
	);
}

/** The Stage in one cell: what the Site waits for, and since when. */
export function StageCell({ stage }: { stage: Stage }) {
	return (
		<div className="flex flex-col gap-1" data-testid="stage">
			<StageBar stage={stage} />
			<span className="flex flex-wrap items-center gap-1.5">
				<Badge kind={BADGE[stage.state]}>{stage.title}</Badge>
				{stage.since ? (
					<span className="text-xs text-muted-foreground">
						<When iso={stage.since} />
					</span>
				) : null}
			</span>
		</div>
	);
}

/** Every step with its time; the current one says what happens now. */
export function Timeline({ stage }: { stage: Stage }) {
	return (
		<ol className="flex flex-col" data-testid="timeline">
			{stage.steps.map((step, i) => {
				const current = !step.done && step.id === stage.step;
				const last = i === stage.steps.length - 1;
				return (
					<li key={step.id} className="flex gap-3" data-testid="timeline-step">
						<div className="flex flex-col items-center">
							<span
								className={cn(
									"mt-1 flex size-4 shrink-0 items-center justify-center rounded-full border-2",
									step.done
										? "border-emerald-500 bg-emerald-500"
										: current
											? cn("border-transparent", DOT[stage.state])
											: "border-muted-foreground/40",
								)}
							/>
							{last ? null : (
								<span
									className={cn(
										"w-0.5 flex-1",
										step.done ? "bg-emerald-500" : "bg-border",
									)}
								/>
							)}
						</div>
						<div className={cn("flex flex-col pb-4", last && "pb-0")}>
							<span
								className={cn(
									"text-sm",
									step.done || current
										? "font-medium"
										: "text-muted-foreground",
								)}
							>
								{step.label}
								{step.at ? (
									<span className="ml-2 font-normal text-muted-foreground">
										<When iso={step.at} />
									</span>
								) : null}
							</span>
							{current ? (
								<div className="mt-1 flex flex-col gap-1">
									<span className="flex flex-wrap items-center gap-1.5">
										<Badge kind={BADGE[stage.state]} testId="stage-title">
											{stage.title}
										</Badge>
										{stage.since ? (
											<span className="text-xs text-muted-foreground">
												since <When iso={stage.since} />
											</span>
										) : null}
									</span>
									<span
										className="text-sm text-muted-foreground"
										data-testid="stage-detail"
									>
										{stage.detail}
									</span>
									{stage.log ? (
										<pre
											className="max-h-80 max-w-full overflow-auto whitespace-pre-wrap break-all rounded-md border bg-muted/50 p-2 font-mono text-xs"
											data-testid="stage-log"
										>
											{stage.log}
										</pre>
									) : null}
								</div>
							) : null}
						</div>
					</li>
				);
			})}
			{stage.step === "live" && stage.steps.every((s) => s.done) ? (
				<li className="mt-2 flex flex-wrap items-center gap-1.5 pl-7">
					<Badge kind={BADGE[stage.state]} testId="stage-title">
						{stage.title}
					</Badge>
					<span className="text-sm text-muted-foreground">{stage.detail}</span>
				</li>
			) : null}
		</ol>
	);
}

/** The install's progress: the bar, what the Box does now and the time left. */
export function InstallBar({ progress }: { progress: InstallProgress }) {
	return (
		<div className="flex flex-col gap-1.5" data-testid="install-bar">
			<div className="flex flex-wrap items-baseline justify-between gap-2 text-sm">
				<span className="font-medium" data-testid="install-label">
					{progress.label}
				</span>
				<span className="text-muted-foreground" data-testid="install-left">
					{progress.percent}%, about {progress.minutesLeft}{" "}
					{progress.minutesLeft === 1 ? "minute" : "minutes"} left
				</span>
			</div>
			<div
				className="h-2.5 w-full overflow-hidden rounded-full bg-muted"
				role="progressbar"
				aria-label="Install progress"
				aria-valuemin={0}
				aria-valuemax={100}
				aria-valuenow={progress.percent}
			>
				<div
					className={cn(
						"h-full rounded-full transition-[width] duration-700",
						progress.estimated
							? "animate-pulse bg-amber-500/60"
							: "bg-amber-500",
					)}
					style={{ width: `${Math.max(progress.percent, 2)}%` }}
				/>
			</div>
			<span
				className="text-xs text-muted-foreground"
				data-testid="install-note"
			>
				{progress.estimated
					? "Estimated from time: the Box sends no signal while it downloads the installer."
					: progress.slow
						? "This step takes longer than usual."
						: "From the Box's own reports. Times are estimates."}{" "}
				Since <When iso={progress.since} />.
			</span>
		</div>
	);
}
