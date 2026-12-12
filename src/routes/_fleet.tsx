import { useQueryClient } from "@tanstack/react-query";
import {
	createFileRoute,
	Link,
	Outlet,
	redirect,
} from "@tanstack/react-router";
import { useRealtimeInvalidation } from "@viktorbarzin/realtime/react";

import { app } from "#/app.config";
import { ThemeSwitch } from "#/components/theme-switch";
import { Button } from "#/components/ui/button";
import { getAccessStatus } from "#/server/access.functions";

/**
 * Every fleet page. Signed-out visitors see a landing page with a sign-in
 * link (200). A signed-in person who is not a Fleet admin goes to /pending.
 * The pages trust nothing here: every server function checks again.
 */
export const Route = createFileRoute("/_fleet")({
	loader: async ({ location }) => {
		const status = await getAccessStatus({
			data: { returnTo: location.href },
		});
		if (status.signedIn && !status.admin) throw redirect({ to: "/pending" });
		return status;
	},
	component: FleetLayout,
});

const NAV = [
	{ to: "/", label: "Fleet" },
	{ to: "/enroll", label: "Enroll" },
	{ to: "/connections", label: "Connections" },
	{ to: "/history", label: "History" },
	{ to: "/base", label: "Golden backup" },
	{ to: "/stick", label: "USB stick" },
	{ to: "/how", label: "How it works" },
] as const;

function FleetLayout() {
	const status = Route.useLoaderData();
	const queryClient = useQueryClient();
	// The worker's writes arrive over SSE; with realtime off the lists poll.
	useRealtimeInvalidation({
		queryClient,
		enabled: status.signedIn && status.realtime,
	});
	if (!status.signedIn)
		return (
			<main className="mx-auto flex min-h-dvh max-w-md flex-col justify-center gap-5 p-6">
				<h1 className="text-2xl font-semibold">{app.displayName}</h1>
				<p className="text-muted-foreground">Sign in to manage the fleet.</p>
				<Button asChild className="self-start">
					<a href={status.signInUrl}>Sign in</a>
				</Button>
			</main>
		);
	return (
		<div className="mx-auto flex min-h-dvh max-w-6xl flex-col gap-5 p-4 sm:p-6">
			<header className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-2 border-b pb-3">
				<div className="flex flex-wrap items-baseline gap-x-6 gap-y-2">
					<h1 className="text-xl font-semibold">{app.displayName}</h1>
					<nav className="flex flex-wrap gap-4 text-sm">
						{NAV.map((item) => (
							<Link
								key={item.to}
								to={item.to}
								className="text-muted-foreground hover:text-foreground"
								activeProps={{ className: "font-medium text-foreground" }}
								activeOptions={{ exact: item.to === "/" }}
							>
								{item.label}
							</Link>
						))}
					</nav>
				</div>
				<span className="flex min-w-0 items-center gap-3 text-sm text-muted-foreground">
					<ThemeSwitch />
					<span className="break-all" data-testid="username">
						{status.username}
					</span>
					{status.signOutUrl ? (
						<a className="underline" href={status.signOutUrl}>
							Sign out
						</a>
					) : null}
				</span>
			</header>
			<Outlet />
		</div>
	);
}
