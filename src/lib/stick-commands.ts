/**
 * Terminal commands that write the USB stick, one set per OS. A Mac and
 * Linux write the image raw with dd, which works on a stick in any format.
 * Windows has no raw writer built in, so PowerShell unpacks the stick's files
 * from a zip onto a FAT32 stick. Client-safe.
 */
import { STICK_IMAGE, STICK_ZIP } from "./stick";

export type StickOs = "mac" | "linux" | "windows";

export const STICK_OSES: { id: StickOs; label: string; shell: string }[] = [
	{ id: "mac", label: "macOS", shell: "Terminal" },
	{ id: "windows", label: "Windows", shell: "PowerShell" },
	{ id: "linux", label: "Linux", shell: "a terminal" },
];

/** The OS a browser runs on, from its user agent; a Mac when it is not clear. */
export function osFromUserAgent(userAgent: string): StickOs {
	if (/Windows/.test(userAgent)) return "windows";
	if (/Macintosh|Mac OS X/.test(userAgent)) return "mac";
	if (/Linux|X11|CrOS/.test(userAgent)) return "linux";
	return "mac";
}

/** What the person types to name the stick, and the placeholder until they do. */
export const STICK_TARGET: Record<
	StickOs,
	{ label: string; placeholder: string; pattern: RegExp }
> = {
	// disk0 is always the Mac's own disk.
	mac: { label: "Disk number", placeholder: "N", pattern: /^[1-9]\d?$/ },
	linux: { label: "Disk name", placeholder: "sdX", pattern: /^sd[a-z]{1,2}$/ },
	// C: is Windows itself.
	windows: { label: "Drive letter", placeholder: "X", pattern: /^[D-Z]$/i },
};

export function validTarget(os: StickOs, target: string): boolean {
	return STICK_TARGET[os].pattern.test(target);
}

export interface StickStep {
	title: string;
	command: string;
	/** What the person should see, or do with the output. */
	expect: string;
}

export function stickCommands(
	os: StickOs,
	origin: string,
	target: string,
): StickStep[] {
	const t = validTarget(os, target)
		? os === "windows"
			? target.toUpperCase()
			: target
		: STICK_TARGET[os].placeholder;
	const img = STICK_IMAGE.fileName;
	if (os === "windows")
		return [
			{
				title: "Download the stick's files and check them",
				command: `cd $HOME\\Downloads; Invoke-WebRequest ${origin}${STICK_ZIP.url} -OutFile ${STICK_ZIP.fileName} -UseBasicParsing; if ((Get-FileHash ${STICK_ZIP.fileName}).Hash -eq '${STICK_ZIP.sha256}') { 'OK' } else { 'Wrong file: download it again' }`,
				expect: "It prints OK.",
			},
			{
				title: "Find the stick",
				command:
					"Get-Volume | Where-Object DriveType -eq Removable | Format-Table DriveLetter, FileSystemType, Size, FileSystemLabel",
				expect:
					"Find the stick by its size and type its letter below. FileSystemType must be FAT32.",
			},
			{
				title: "Copy the files onto the stick",
				command: `cd $HOME\\Downloads; Expand-Archive ${STICK_ZIP.fileName} -DestinationPath ${t}:\\ -Force`,
				expect: "Then eject the stick in File Explorer. Its other files stay.",
			},
		];
	const check =
		os === "mac"
			? `echo "${STICK_IMAGE.sha256}  ${img}" | shasum -a 256 -c`
			: `echo "${STICK_IMAGE.sha256}  ${img}" | sha256sum -c`;
	const download: StickStep = {
		title: "Download the image and check it",
		command: `mkdir -p ~/Downloads && cd ~/Downloads && curl -fLO ${origin}${STICK_IMAGE.url} && ${check}`,
		expect: `It prints ${img}: OK.`,
	};
	if (os === "mac")
		return [
			download,
			{
				title: "Find the stick",
				command: "diskutil list external physical",
				expect:
					"Find the disk with the stick's size, such as /dev/disk4, and type its number below.",
			},
			{
				title: "Write the image. This erases the stick",
				command: `cd ~/Downloads && diskutil unmountDisk /dev/disk${t} && sudo dd if=${img} of=/dev/rdisk${t} bs=4m && diskutil eject /dev/disk${t}`,
				expect:
					"It asks for your Mac password, writes for a second and ejects the stick.",
			},
		];
	return [
		download,
		{
			title: "Find the stick",
			command: "lsblk -d -o NAME,SIZE,TRAN,MODEL",
			expect: "The stick has usb under TRAN. Type its name below, such as sdb.",
		},
		{
			title: "Write the image. This erases the stick",
			command: `cd ~/Downloads && sudo umount /dev/${t}* 2>/dev/null; sudo dd if=${img} of=/dev/${t} bs=4M conv=fsync status=progress && sync`,
			expect: "It asks for your password and writes for a second.",
		},
	];
}
