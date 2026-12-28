import { createFileRoute, redirect, useRouter } from "@tanstack/react-router";
import { Button, buttonVariants, cn } from "@viktorbarzin/ui";
import { useState } from "react";
import { app } from "#/app.config";
import { getAccessStatus, recheckAccess } from "#/server/access.functions";

/**
 * For a signed-in person who is not a Fleet admin. Nobody is approved from
 * here: Fleet admins are the app's admins group, set in Terraform. "Check
 * again" asks Authentik now, after someone was added there.
 */
export const Route = createFileRoute("/pending")({
	loader: async () => {
		const status = await getAccessStatus({ data: { returnTo: "/pending" } });
		if (status.cloud) throw redirect({ to: "/" });
		return status;
	},
	component: PendingPage,
});

function PendingPage() {
	const status = Route.useLoaderData();
	const router = useRouter();
	const [checking, setChecking] = useState(false);
	const [stillWaiting, setStillWaiting] = useState(false);

	async function checkAgain() {
		setChecking(true);
		const next = await recheckAccess();
		setChecking(false);
		setStillWaiting(!next.admin);
		await router.invalidate();
	}

	return (
		<main
			data-app-root=""
			className="mx-auto flex min-h-dvh max-w-md flex-col justify-center gap-5 p-6"
		>
			<h1 className="text-2xl font-semibold">{app.displayName}</h1>
			{!status.signedIn ? (
				<>
					<p className="text-muted-foreground">
						Sign in to use {app.displayName}.
					</p>
					<a
						href={status.signInUrl}
						className={cn(buttonVariants(), "self-start")}
					>
						Sign in
					</a>
				</>
			) : status.admin ? (
				<>
					<p data-testid="access-granted">
						You have access, {status.username}.
					</p>
					<a href="/" className={cn(buttonVariants(), "self-start")}>
						Open {app.displayName}
					</a>
				</>
			) : (
				<>
					<p data-testid="access-pending">
						You are signed in as <strong>{status.username}</strong>. Only Fleet
						admins use {app.displayName}. Ask Viktor to add you to the
						{app.adminsGroup} group.
					</p>
					{stillWaiting ? (
						<output className="text-sm text-muted-foreground">
							Not a Fleet admin yet.
						</output>
					) : null}
					<div className="flex gap-3">
						<Button onClick={checkAgain} disabled={checking}>
							{checking ? "Checking..." : "Check again"}
						</Button>
					</div>
				</>
			)}
		</main>
	);
}
