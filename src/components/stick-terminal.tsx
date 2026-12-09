import { useEffect, useId, useState } from "react";

import { Section } from "#/components/fleet";
import { Button } from "#/components/ui/button";
import { Input } from "#/components/ui/input";
import {
	osFromUserAgent,
	STICK_OSES,
	STICK_TARGET,
	type StickOs,
	stickCommands,
	validTarget,
} from "#/lib/stick-commands";
import { cn } from "#/lib/utils";

/** Commands to paste in a terminal, one tab per OS; this browser's OS is picked first. */
export function StickTerminal() {
	const [detected, setDetected] = useState<StickOs | null>(null);
	const [os, setOs] = useState<StickOs>("mac");
	const [origin, setOrigin] = useState("");
	const [targets, setTargets] = useState<Record<StickOs, string>>({
		mac: "",
		linux: "",
		windows: "",
	});
	useEffect(() => {
		const found = osFromUserAgent(navigator.userAgent);
		setDetected(found);
		setOs(found);
		setOrigin(window.location.origin);
	}, []);

	const target = targets[os];
	const steps = stickCommands(os, origin, target);
	const shell = STICK_OSES.find((o) => o.id === os)?.shell ?? "a terminal";
	const inputId = useId();

	return (
		<Section title="Or write it from a terminal">
			<div role="tablist" className="flex flex-wrap gap-1 border-b">
				{STICK_OSES.map((o) => (
					<button
						key={o.id}
						type="button"
						role="tab"
						aria-selected={os === o.id}
						onClick={() => setOs(o.id)}
						className={cn(
							"-mb-px border-b-2 px-3 py-1.5 text-sm",
							os === o.id
								? "border-foreground font-medium"
								: "border-transparent text-muted-foreground hover:text-foreground",
						)}
					>
						{o.label}
						{detected === o.id ? (
							<span className="ml-1 text-xs text-muted-foreground">
								(this computer)
							</span>
						) : null}
					</button>
				))}
			</div>
			<div role="tabpanel" className="flex flex-col gap-3">
				<p className="text-sm text-muted-foreground">
					Plug in the stick, open {shell} and paste each command.
					{os === "windows"
						? " The stick must be FAT32; its other files stay."
						: " The stick can be in any format."}
				</p>
				<ol className="flex flex-col gap-3">
					{steps.map((step, i) => (
						<li key={step.title} className="flex flex-col gap-1.5">
							<span className="text-sm font-medium">
								{i + 1}. {step.title}
							</span>
							{i === steps.length - 1 ? (
								<TargetInput
									id={inputId}
									os={os}
									value={target}
									onChange={(value) =>
										setTargets((all) => ({ ...all, [os]: value.trim() }))
									}
								/>
							) : null}
							<CommandBlock
								command={step.command}
								ready={i < steps.length - 1 || validTarget(os, target)}
							/>
							<span className="text-xs text-muted-foreground">
								{step.expect}
							</span>
						</li>
					))}
				</ol>
			</div>
		</Section>
	);
}

function TargetInput({
	id,
	os,
	value,
	onChange,
}: {
	id: string;
	os: StickOs;
	value: string;
	onChange: (value: string) => void;
}) {
	const { label, placeholder } = STICK_TARGET[os];
	const invalid = value !== "" && !validTarget(os, value);
	return (
		<div className="flex flex-wrap items-center gap-2">
			<label htmlFor={id} className="text-sm">
				{label}
			</label>
			<Input
				id={id}
				value={value}
				placeholder={placeholder}
				onChange={(e) => onChange(e.target.value)}
				aria-invalid={invalid}
				className="w-24 font-mono"
				autoComplete="off"
				spellCheck={false}
			/>
			{invalid ? (
				<span role="alert" className="text-xs text-destructive">
					{os === "mac"
						? "Type the number only, such as 4. Disk 0 is the Mac's own disk."
						: os === "linux"
							? "Type the disk, not a partition, such as sdb."
							: "Type one letter, such as E. C is Windows itself."}
				</span>
			) : null}
		</div>
	);
}

function CommandBlock({ command, ready }: { command: string; ready: boolean }) {
	const [copied, setCopied] = useState(false);
	const copy = () => {
		navigator.clipboard.writeText(command).then(
			() => {
				setCopied(true);
				setTimeout(() => setCopied(false), 2000);
			},
			() => setCopied(false),
		);
	};
	return (
		<div className="flex items-start gap-2">
			<pre
				data-testid="stick-command"
				className="min-w-0 flex-1 overflow-x-auto whitespace-pre-wrap break-all rounded-md bg-muted px-3 py-2 font-mono text-xs"
			>
				{command}
			</pre>
			<Button
				type="button"
				variant="outline"
				size="sm"
				onClick={copy}
				disabled={!ready}
			>
				{copied ? "Copied" : "Copy"}
			</Button>
		</div>
	);
}
