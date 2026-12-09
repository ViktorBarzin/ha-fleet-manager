/**
 * Terminal commands that format a USB stick as FAT32, one set per OS, so
 * the browser can write the stick's files onto it. Each format command
 * checks first that the disk is on USB. Client-safe.
 */

export type StickOs = "mac" | "linux" | "windows";

export const STICK_OSES: { id: StickOs; label: string; open: string }[] = [
	{
		id: "mac",
		label: "macOS",
		open: "Open Terminal: press Command and Space, type Terminal and press Return.",
	},
	{
		id: "windows",
		label: "Windows",
		open: "Open PowerShell as administrator: click Start, type PowerShell, then click Run as administrator.",
	},
	{ id: "linux", label: "Linux", open: "Open a terminal." },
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
	{ label: string; placeholder: string; pattern: RegExp; hint: string }
> = {
	mac: {
		label: "Disk number",
		placeholder: "N",
		pattern: /^[1-9]\d?$/,
		hint: "Type the number only, such as 4. Disk 0 is the Mac's own disk.",
	},
	windows: {
		label: "Disk number",
		placeholder: "N",
		pattern: /^[1-9]\d?$/,
		hint: "Type the Number only, such as 2. Disk 0 is Windows' own disk.",
	},
	linux: {
		label: "Disk name",
		placeholder: "sdX",
		pattern: /^sd[a-z]{1,2}$/,
		hint: "Type the disk, not a partition, such as sdb.",
	},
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

/** The volume label; FAT allows 11 upper-case characters. */
const LABEL = "HAFLEET";

export function formatCommands(os: StickOs, target: string): StickStep[] {
	const t = validTarget(os, target) ? target : STICK_TARGET[os].placeholder;
	if (os === "mac")
		return [
			{
				title: "Find the stick",
				command: "diskutil list external physical",
				expect:
					"Find the disk with the stick's size, such as /dev/disk4, and type its number below.",
			},
			{
				title: "Format it as FAT32. This erases the stick",
				command: `if diskutil info /dev/disk${t} | grep -q 'Protocol: *USB'; then diskutil eraseDisk FAT32 ${LABEL} MBRFormat /dev/disk${t}; else echo 'disk${t} is not a USB disk'; fi`,
				expect: `It ends with "Finished erase"; the stick shows as ${LABEL} in Finder.`,
			},
		];
	if (os === "windows")
		return [
			{
				title: "Find the stick",
				command:
					"Get-Disk | Where-Object BusType -eq USB | Format-Table Number, FriendlyName, Size",
				expect: "Find the stick by its size and type its Number below.",
			},
			{
				title: "Format it as FAT32. This erases the stick",
				command: `$n = ${t}; if ((Get-Disk -Number $n).BusType -ne 'USB') { "Disk $n is not a USB disk" } else { Clear-Disk -Number $n -RemoveData -RemoveOEM -Confirm:$false; Initialize-Disk -Number $n -PartitionStyle MBR; $size = [Math]::Min((Get-Disk -Number $n).LargestFreeExtent, 32GB); New-Partition -DiskNumber $n -Size $size -AssignDriveLetter | Format-Volume -FileSystem FAT32 -NewFileSystemLabel ${LABEL} -Confirm:$false }`,
				expect: `It prints the new ${LABEL} drive. Windows formats FAT32 up to 32 GB, so a bigger stick gets a 32 GB part, which is plenty.`,
			},
		];
	return [
		{
			title: "Find the stick",
			command: "lsblk -d -o NAME,SIZE,TRAN,MODEL",
			expect: "The stick has usb under TRAN. Type its name below, such as sdb.",
		},
		{
			title: "Format it as FAT32. This erases the stick",
			command: `if [ "$(lsblk -dno TRAN /dev/${t})" = usb ]; then sudo umount /dev/${t}* 2>/dev/null; printf 'label: dos\\ntype=c\\n' | sudo sfdisk --wipe always /dev/${t} && sudo mkfs.vfat -F 32 -n ${LABEL} /dev/${t}1; else echo '${t} is not a USB disk'; fi`,
			expect:
				"mkfs.vfat comes with dosfstools. Then unplug the stick and plug it back in.",
		},
	];
}
