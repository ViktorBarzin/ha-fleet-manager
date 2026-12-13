import { useQueryClient } from "@tanstack/react-query";
import {
	createFileRoute,
	Link,
	Outlet,
	redirect,
} from "@tanstack/react-router";
import { useRealtimeInvalidation } from "@viktorbarzin/realtime/react";
import { useState } from "react";

import { app } from "#/app.config";
import { ThemeSwitch } from "#/components/theme-switch";
import { Button } from "#/components/ui/button";
import { cn } from "#/lib/utils";
import { getAccessStatus, type PageAccess } from "#/server/access.functions";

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
	// Phones get the page links behind a Menu button; wider screens see them.
	const [menuOpen, setMenuOpen] = useState(false);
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
			<header className="border-b pb-3">
				<div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2">
					<div className="flex flex-wrap items-baseline gap-x-6 gap-y-2">
						<h1 className="text-xl font-semibold">{app.displayName}</h1>
						<nav className="hidden flex-wrap gap-4 text-sm md:flex">
							<NavLinks />
						</nav>
					</div>
					<span className="hidden min-w-0 items-center gap-3 text-sm text-muted-foreground md:flex">
						<Account status={status} testId="username" />
					</span>
					<Button
						variant="outline"
						size="sm"
						className="md:hidden"
						aria-expanded={menuOpen}
						onClick={() => setMenuOpen((open) => !open)}
					>
						<MenuIcon open={menuOpen} />
						Menu
					</Button>
				</div>
				{menuOpen ? (
					<div
						className="mt-3 flex flex-col gap-1 md:hidden"
						data-testid="menu"
					>
						<nav className="flex flex-col text-base">
							<NavLinks onPick={() => setMenuOpen(false)} block />
						</nav>
						<span className="mt-2 flex min-w-0 flex-wrap items-center gap-3 border-t pt-3 text-sm text-muted-foreground">
							<Account status={status} />
						</span>
					</div>
				) : null}
			</header>
			<Outlet />
		</div>
	);
}

function NavLinks({
	onPick,
	block = false,
}: {
	onPick?: () => void;
	block?: boolean;
}) {
	return NAV.map((item) => (
		<Link
			key={item.to}
			to={item.to}
			onClick={onPick}
			className={cn(
				"text-muted-foreground hover:text-foreground",
				block && "rounded-md px-2 py-2.5 hover:bg-muted",
			)}
			activeProps={{ className: "font-medium text-foreground" }}
			activeOptions={{ exact: item.to === "/" }}
		>
			{item.label}
		</Link>
	));
}

/** The theme, who is signed in and the way out. */
function Account({
	status,
	testId,
}: {
	status: Pick<PageAccess, "username" | "signOutUrl">;
	testId?: string;
}) {
	return (
		<>
			<ThemeSwitch />
			<span className="break-all" data-testid={testId}>
				{status.username}
			</span>
			{status.signOutUrl ? (
				<a className="underline" href={status.signOutUrl}>
					Sign out
				</a>
			) : null}
		</>
	);
}

/** Three lines, or a cross while the menu is open. */
function MenuIcon({ open }: { open: boolean }) {
	return (
		<svg
			aria-hidden="true"
			viewBox="0 0 24 24"
			className="size-4"
			fill="none"
			stroke="currentColor"
			strokeWidth="2"
			strokeLinecap="round"
		>
			{open ? (
				<path d="M6 6l12 12M18 6L6 18" />
			) : (
				<path d="M4 7h16M4 12h16M4 17h16" />
			)}
		</svg>
	);
}
