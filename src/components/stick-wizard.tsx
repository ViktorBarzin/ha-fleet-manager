import { Link } from "@tanstack/react-router";
import {
	Button,
	CardContent,
	CardFooter,
	CardHeader,
	CardTitle,
	Input,
	Card as LibraryCard,
} from "@viktorbarzin/ui";
import { type ReactNode, useEffect, useId, useState } from "react";
import {
	STICK_IMAGE,
	type StickDirectory,
	sha256Hex,
	stickFiles,
	verifyStick,
	writeStick,
} from "#/lib/stick";
import {
	formatCommands,
	osFromUserAgent,
	STICK_OSES,
	STICK_TARGET,
	type StickOs,
	validTarget,
} from "#/lib/stick-commands";

/** Chrome and Edge on a computer have it; Safari, Firefox and phones do not. */
type DirectoryPicker = (options: {
	id: string;
	mode: "readwrite";
}) => Promise<FileSystemDirectoryHandle & StickDirectory>;

function directoryPicker(): DirectoryPicker | null {
	const picker: unknown = Reflect.get(window, "showDirectoryPicker");
	return typeof picker === "function"
		? (options) => Reflect.apply(picker, window, [options])
		: null;
}

/** One screen of the wizard. */
type Screen =
	| { id: "fat32" }
	| { id: "os" }
	| { id: "find"; os: StickOs }
	| { id: "format"; os: StickOs }
	| { id: "write" }
	| { id: "ready"; files: number }
	| { id: "image" };

type WriteState =
	| { kind: "idle" }
	| { kind: "busy"; label: string }
	| { kind: "failed"; message: string };

/**
 * Picks the stick, then copies the image's files onto it and reads them back.
 * Returns the number of files, or null when the person closed the picker.
 */
async function writeToStick(
	picker: DirectoryPicker,
	show: (label: string) => void,
): Promise<number | null> {
	let root: FileSystemDirectoryHandle & StickDirectory;
	try {
		root = await picker({ id: "ha-fleet-stick", mode: "readwrite" });
	} catch (err) {
		if (err instanceof DOMException && err.name === "AbortError") return null;
		throw err;
	}
	show("Getting the image");
	const response = await fetch(STICK_IMAGE.url);
	if (!response.ok)
		throw new Error(`The app answered ${response.status} for the image`);
	const image = new Uint8Array(await response.arrayBuffer());
	if ((await sha256Hex(image)) !== STICK_IMAGE.sha256)
		throw new Error("The image the app sent is not the pinned one");
	const files = stickFiles(image);
	let done = 0;
	await writeStick(root, files, (file) => {
		done += 1;
		show(`Writing ${done} of ${files.length}: ${file.path}`);
	});
	show("Reading the files back");
	const wrong = await verifyStick(root, files);
	if (wrong.length > 0)
		throw new Error(`These files read back different: ${wrong.join(", ")}`);
	return files.length;
}

/** The stick, one question or one command at a time. */
export function StickWizard() {
	const [picker, setPicker] = useState<DirectoryPicker | null | undefined>();
	const [detected, setDetected] = useState<StickOs>("mac");
	const [trail, setTrail] = useState<Screen[]>([{ id: "fat32" }]);
	const [targets, setTargets] = useState<Record<StickOs, string>>({
		mac: "",
		linux: "",
		windows: "",
	});
	useEffect(() => {
		// A function given to a state setter is called as an updater: wrap it.
		setPicker(() => directoryPicker());
		setDetected(osFromUserAgent(navigator.userAgent));
	}, []);

	const screen = trail.at(-1) ?? { id: "fat32" };
	const go = (next: Screen) => setTrail((t) => [...t, next]);
	const back = () => setTrail((t) => (t.length > 1 ? t.slice(0, -1) : t));
	const restart = () => setTrail([{ id: "fat32" }]);
	const backButton =
		trail.length > 1 ? (
			<Button variant="outline" onClick={back}>
				Back
			</Button>
		) : null;

	if (picker === undefined) return <Card title="USB stick">{null}</Card>;
	if (picker === null) return <ImageScreen cannotWrite actions={null} />;

	switch (screen.id) {
		case "fat32":
			return (
				<Card
					title="Is the stick formatted as FAT32?"
					actions={
						<>
							<Button onClick={() => go({ id: "write" })}>
								Yes, it is FAT32
							</Button>
							<Button variant="outline" onClick={() => go({ id: "os" })}>
								No, or I'm not sure
							</Button>
						</>
					}
					aside={
						<button
							type="button"
							className="text-xs text-muted-foreground underline"
							onClick={() => go({ id: "image" })}
						>
							Use balenaEtcher instead
						</button>
					}
				>
					FAT32 is the format a Box can boot. Sticks up to 32 GB usually come as
					FAT32; bigger ones usually come as exFAT, which a Box cannot boot.
				</Card>
			);
		case "os": {
			const oses = [...STICK_OSES].sort(
				(a, b) => Number(b.id === detected) - Number(a.id === detected),
			);
			return (
				<Card title="Which computer is the stick in?" actions={backButton}>
					<div className="flex flex-wrap gap-2">
						{oses.map((o) => (
							<Button
								key={o.id}
								data-testid="os-choice"
								variant={o.id === detected ? "default" : "outline"}
								onClick={() => go({ id: "find", os: o.id })}
							>
								{o.label}
								{o.id === detected ? (
									<span className="text-xs opacity-70">(this computer)</span>
								) : null}
							</Button>
						))}
					</div>
				</Card>
			);
		}
		case "find": {
			const { os } = screen;
			const [find] = formatCommands(os, targets[os]);
			const target = targets[os];
			return (
				<Card
					title="Find the stick"
					actions={
						<>
							{backButton}
							<Button
								disabled={!validTarget(os, target)}
								onClick={() => go({ id: "format", os })}
							>
								Next
							</Button>
						</>
					}
				>
					<p>{STICK_OSES.find((o) => o.id === os)?.open}</p>
					<p>Then paste this to list the disks:</p>
					{find ? <CommandBlock command={find.command} /> : null}
					<p className="text-muted-foreground">{find?.expect}</p>
					<TargetInput
						os={os}
						value={target}
						onChange={(value) =>
							setTargets((all) => ({ ...all, [os]: value.trim() }))
						}
					/>
				</Card>
			);
		}
		case "format": {
			const { os } = screen;
			const [, format] = formatCommands(os, targets[os]);
			return (
				<Card
					title="Format the stick"
					actions={
						<>
							{backButton}
							<Button onClick={() => go({ id: "write" })}>
								Done, it is formatted
							</Button>
						</>
					}
				>
					<p className="font-medium">
						This erases everything on the stick. Copy off anything you need
						first.
					</p>
					<p>Paste this:</p>
					{format ? <CommandBlock command={format.command} /> : null}
					<p className="text-muted-foreground">{format?.expect}</p>
					<p className="text-muted-foreground">
						If it says the disk is not a USB disk, go back and check the disk.
					</p>
				</Card>
			);
		}
		case "write":
			return (
				<WriteScreen
					picker={picker}
					back={backButton}
					onReady={(files) => go({ id: "ready", files })}
					onFormat={() => go({ id: "os" })}
				/>
			);
		case "ready":
			return (
				<Card
					title="Stick ready"
					actions={
						<Button variant="outline" onClick={restart}>
							Write another stick
						</Button>
					}
				>
					<p>
						{screen.files} files written and checked. Eject the stick before you
						unplug it.
					</p>
					<p className="text-muted-foreground">
						Next, the Installer plugs it into the Box and turns it on: step 3 in{" "}
						<Link to="/how" className="underline">
							How it works
						</Link>
						. Once the Site shows Installed, the stick can go to the next Box.
					</p>
				</Card>
			);
		case "image":
			return <ImageScreen cannotWrite={false} actions={backButton} />;
	}
}

function WriteScreen({
	picker,
	back,
	onReady,
	onFormat,
}: {
	picker: DirectoryPicker;
	back: ReactNode;
	onReady: (files: number) => void;
	onFormat: () => void;
}) {
	const [state, setState] = useState<WriteState>({ kind: "idle" });
	const start = () => {
		writeToStick(picker, (label) => setState({ kind: "busy", label })).then(
			(files) => (files === null ? setState({ kind: "idle" }) : onReady(files)),
			(err: unknown) =>
				setState({
					kind: "failed",
					message: err instanceof Error ? err.message : String(err),
				}),
		);
	};
	return (
		<Card
			title="Write the boot files"
			actions={
				<>
					{back}
					<Button onClick={start} disabled={state.kind === "busy"}>
						{state.kind === "failed" ? "Try again" : "Write to stick"}
					</Button>
				</>
			}
		>
			<p>
				Click Write to stick. In the window that opens, pick the stick itself,
				not a folder on it, then allow editing.
			</p>
			<p className="text-muted-foreground">
				Files already on the stick stay; only the boot files are replaced.
			</p>
			{state.kind === "busy" ? (
				<output className="text-muted-foreground">{state.label}</output>
			) : null}
			{state.kind === "failed" ? (
				<div role="alert" className="flex flex-col gap-1 text-destructive">
					<p>{state.message}</p>
					<p>
						If the stick is not FAT32,{" "}
						<button type="button" className="underline" onClick={onFormat}>
							format it first
						</button>
						.
					</p>
				</div>
			) : null}
		</Card>
	);
}

function ImageScreen({
	cannotWrite,
	actions,
}: {
	cannotWrite: boolean;
	actions: ReactNode;
}) {
	return (
		<Card
			title={
				cannotWrite
					? "This browser cannot write to a USB stick"
					: "Write the image with balenaEtcher"
			}
			actions={actions}
		>
			{cannotWrite ? (
				<p>
					Open this page in Chrome or Edge on a computer. Or download the image
					and write it with balenaEtcher or Raspberry Pi Imager.
				</p>
			) : (
				<p>Download the image and write it with balenaEtcher.</p>
			)}
			<p>
				<a
					href={STICK_IMAGE.url}
					download={STICK_IMAGE.fileName}
					className="font-medium underline"
				>
					Download {STICK_IMAGE.fileName}
				</a>{" "}
				(3 MB). Writing it erases the stick; any format works.
			</p>
			<p className="break-all text-xs text-muted-foreground">
				SHA-256 {STICK_IMAGE.sha256}
			</p>
		</Card>
	);
}

function Card({
	title,
	children,
	actions,
	aside,
}: {
	title: string;
	children: ReactNode;
	actions?: ReactNode;
	aside?: ReactNode;
}) {
	return (
		<LibraryCard className="max-w-2xl">
			<CardHeader>
				{/* A step under the page's own h2 "USB stick". */}
				<CardTitle aria-level={3}>{title}</CardTitle>
			</CardHeader>
			<CardContent className="flex flex-col gap-3">{children}</CardContent>
			{actions || aside ? (
				<CardFooter className="flex-wrap gap-3">
					{actions}
					{aside ? <span className="ml-auto">{aside}</span> : null}
				</CardFooter>
			) : null}
		</LibraryCard>
	);
}

function TargetInput({
	os,
	value,
	onChange,
}: {
	os: StickOs;
	value: string;
	onChange: (value: string) => void;
}) {
	const id = useId();
	const { label, placeholder, hint } = STICK_TARGET[os];
	const invalid = value !== "" && !validTarget(os, value);
	return (
		<div className="flex flex-wrap items-center gap-2">
			<label htmlFor={id} className="font-medium">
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
					{hint}
				</span>
			) : null}
		</div>
	);
}

function CommandBlock({ command }: { command: string }) {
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
			<Button type="button" variant="outline" size="sm" onClick={copy}>
				{copied ? "Copied" : "Copy"}
			</Button>
		</div>
	);
}
