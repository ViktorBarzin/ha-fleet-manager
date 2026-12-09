import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState } from "react";

import { Section } from "#/components/fleet";
import { StickTerminal } from "#/components/stick-terminal";
import { Button } from "#/components/ui/button";
import {
	STICK_IMAGE,
	type StickDirectory,
	sha256Hex,
	stickFiles,
	verifyStick,
	writeStick,
} from "#/lib/stick";

/** The USB stick: write its files from the browser, or download the image. */
export const Route = createFileRoute("/_fleet/stick")({
	component: StickPage,
});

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

type WriteState =
	| { kind: "idle" }
	| { kind: "busy"; label: string }
	| { kind: "ready"; folder: string; files: number }
	| { kind: "failed"; message: string };

async function writeToStick(
	picker: DirectoryPicker,
	show: (state: WriteState) => void,
): Promise<WriteState> {
	let root: FileSystemDirectoryHandle & StickDirectory;
	try {
		root = await picker({ id: "ha-fleet-stick", mode: "readwrite" });
	} catch (err) {
		if (err instanceof DOMException && err.name === "AbortError")
			return { kind: "idle" };
		throw err;
	}
	show({ kind: "busy", label: "Getting the image" });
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
		show({
			kind: "busy",
			label: `Writing ${done} of ${files.length}: ${file.path}`,
		});
	});
	show({ kind: "busy", label: "Reading the files back" });
	const wrong = await verifyStick(root, files);
	if (wrong.length > 0)
		throw new Error(`These files read back different: ${wrong.join(", ")}`);
	return { kind: "ready", folder: root.name, files: files.length };
}

function StickPage() {
	const [picker, setPicker] = useState<DirectoryPicker | null | undefined>();
	const [state, setState] = useState<WriteState>({ kind: "idle" });
	// A function given to a state setter is called as an updater: wrap it.
	useEffect(() => setPicker(() => directoryPicker()), []);

	const start = () => {
		if (!picker) return;
		writeToStick(picker, setState).then(setState, (err: unknown) =>
			setState({
				kind: "failed",
				message: err instanceof Error ? err.message : String(err),
			}),
		);
	};

	return (
		<main className="flex flex-col gap-4">
			<div>
				<h2 className="text-lg font-semibold">USB stick</h2>
				<p className="text-sm text-muted-foreground">
					A Box boots from this stick once, for its first install. The install
					puts the same boot files on the Box's own disk, so take the stick out
					when the Site shows Installed and use it for the next Box. One stick
					installs every Box.
				</p>
			</div>

			<Section title="Write it from this browser">
				<ol className="list-decimal space-y-1 pl-5 text-sm">
					<li>
						Plug in a USB stick formatted as FAT32. Any size works. Its files
						stay; only the boot files are replaced.
					</li>
					<li>
						Click Write to stick. Pick the stick itself, not a folder on it, and
						allow editing.
					</li>
					<li>Wait for Stick ready, then eject the stick.</li>
				</ol>
				<div className="flex flex-wrap items-center gap-3">
					<Button onClick={start} disabled={!picker || state.kind === "busy"}>
						Write to stick
					</Button>
					<StateNote state={state} />
				</div>
				{picker === null ? (
					<p className="text-sm text-muted-foreground">
						This browser cannot write to a USB stick. Use Chrome or Edge on a
						computer, or write the image below.
					</p>
				) : null}
				<p className="text-xs text-muted-foreground">
					Sticks of 64 GB and more often come formatted as exFAT, which the Box
					cannot boot. Format it first: on a Mac, Disk Utility, Erase, MS-DOS
					(FAT); on Windows, Format, FAT32, which Windows offers on sticks up to
					32 GB.
				</p>
			</Section>

			<StickTerminal />

			<Section title="Or write the image with an app">
				<p className="text-sm">
					<a
						href={STICK_IMAGE.url}
						download={STICK_IMAGE.fileName}
						className="underline"
					>
						Download {STICK_IMAGE.fileName}
					</a>{" "}
					(3 MB) and write it with balenaEtcher or Raspberry Pi Imager. This
					erases the stick.
				</p>
				<p className="break-all text-xs text-muted-foreground">
					SHA-256 {STICK_IMAGE.sha256}
				</p>
			</Section>

			<Section title="What is on it">
				<dl className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1 text-sm">
					<dt className="font-mono text-xs">EFI/BOOT/BOOTX64.EFI</dt>
					<dd>
						The Microsoft-signed shim, so the Box boots it with Secure Boot on.
					</dd>
					<dt className="font-mono text-xs">EFI/BOOT/IPXE.EFI</dt>
					<dd>iPXE, signed for the shim.</dd>
					<dt className="font-mono text-xs">autoexec.ipxe</dt>
					<dd>
						Asks the boot server what to do. An enrolled Box gets the installer;
						any other Box boots its own disk.
					</dd>
				</dl>
				<p className="text-xs text-muted-foreground">
					The other files come with iPXE's image and do nothing on a Box. The
					stick holds no keys or logins.
				</p>
			</Section>
		</main>
	);
}

function StateNote({ state }: { state: WriteState }) {
	if (state.kind === "idle") return null;
	return (
		<span
			data-testid="stick-state"
			role={state.kind === "failed" ? "alert" : "status"}
			className={
				state.kind === "failed"
					? "text-sm text-destructive"
					: state.kind === "ready"
						? "text-sm font-medium text-emerald-700 dark:text-emerald-400"
						: "text-sm text-muted-foreground"
			}
		>
			{state.kind === "busy"
				? state.label
				: state.kind === "ready"
					? `Stick ready: ${state.files} files written to ${state.folder || "the stick"} and checked. Eject it before you unplug it.`
					: state.message}
		</span>
	);
}
