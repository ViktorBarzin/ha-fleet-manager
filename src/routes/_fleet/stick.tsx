import { createFileRoute } from "@tanstack/react-router";

import { StickWizard } from "#/components/stick-wizard";

/** The USB stick: a wizard that formats it if needed and writes its files. */
export const Route = createFileRoute("/_fleet/stick")({
	component: StickPage,
});

function StickPage() {
	return (
		<main className="flex flex-col gap-4">
			<div className="max-w-2xl">
				<h2 className="text-lg font-semibold">USB stick</h2>
				<p className="text-sm text-muted-foreground">
					A Box boots from this stick for its first install only, so one stick
					installs every Box.
				</p>
			</div>

			<StickWizard />

			<details className="max-w-2xl text-sm">
				<summary className="cursor-pointer text-muted-foreground">
					What is on the stick
				</summary>
				<dl className="mt-2 grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1">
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
				<p className="mt-2 text-xs text-muted-foreground">
					The other files come with iPXE's image and do nothing on a Box. The
					stick holds no keys or logins. The install copies the same boot files
					onto the Box's own disk, which is why the stick is needed only once.
				</p>
			</details>
		</main>
	);
}
