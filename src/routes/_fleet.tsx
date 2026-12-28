import { useQueryClient } from "@tanstack/react-query";
import {
	createFileRoute,
	Outlet,
	redirect,
	useLocation,
} from "@tanstack/react-router";
import { useRealtimeInvalidation } from "@viktorbarzin/realtime/react";
import {
	buttonVariants,
	cn,
	SidebarTrigger,
	useSidebar,
} from "@viktorbarzin/ui";
import { ModeSwitch } from "@viktorbarzin/ui/mode";
import { AppShell, type NavItem } from "@viktorbarzin/ui/shell";
import {
	BookOpenIcon,
	FileArchiveIcon,
	GlobeIcon,
	HistoryIcon,
	PlusIcon,
	ServerIcon,
	UsbIcon,
} from "lucide-react";
import { useEffect } from "react";

import { app } from "#/app.config";
import { AppLink } from "#/components/app-link";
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

/**
 * The fleet's pages: one list for the desktop sidebar and the phone tab bar.
 * The tab bar holds five; the rest are in the phone's Menu (the sidebar).
 */
const NAV: Omit<NavItem, "active">[] = [
	{ to: "/", label: "Fleet", icon: ServerIcon },
	{ to: "/enroll", label: "Add Site", icon: PlusIcon },
	{ to: "/connections", label: "Domains", icon: GlobeIcon },
	{ to: "/history", label: "History", icon: HistoryIcon },
	{ to: "/base", label: "Template", icon: FileArchiveIcon },
	{ to: "/stick", label: "USB stick", icon: UsbIcon, phone: false },
	{ to: "/how", label: "How it works", icon: BookOpenIcon, phone: false },
];

function navItems(pathname: string): NavItem[] {
	return NAV.map((item) => ({
		...item,
		active:
			item.to === "/"
				? pathname === "/"
				: pathname === item.to || pathname.startsWith(`${item.to}/`),
	}));
}

function FleetLayout() {
	const status = Route.useLoaderData();
	const queryClient = useQueryClient();
	const { pathname } = useLocation();
	// The worker's writes arrive over SSE; with realtime off the lists poll.
	useRealtimeInvalidation({
		queryClient,
		enabled: status.signedIn && status.realtime,
	});
	if (!status.signedIn)
		return (
			<main
				data-app-root=""
				className="mx-auto flex min-h-dvh max-w-md flex-col justify-center gap-5 p-6"
			>
				<h1 className="text-2xl font-semibold">{app.displayName}</h1>
				<p className="text-muted-foreground">Sign in to manage the fleet.</p>
				<a
					href={status.signInUrl}
					className={cn(buttonVariants(), "self-start")}
				>
					Sign in
				</a>
			</main>
		);
	return (
		<AppShell
			appName={app.displayName}
			nav={navItems(pathname)}
			LinkComponent={AppLink}
			sidebarFooter={<Account status={status} />}
		>
			<PhoneBar pathname={pathname} />
			<div className="mx-auto flex w-full max-w-6xl flex-col gap-5 p-4 md:p-6">
				<Outlet />
			</div>
		</AppShell>
	);
}

/**
 * Phones: the app's name and a Menu button that opens the sidebar with
 * every page, the colour mode and the account. It closes after a pick.
 */
function PhoneBar({ pathname }: { pathname: string }) {
	const { setOpenMobile } = useSidebar();
	// biome-ignore lint/correctness/useExhaustiveDependencies: close on every new page
	useEffect(() => setOpenMobile(false), [pathname, setOpenMobile]);
	return (
		<div className="flex items-center justify-between gap-3 border-b px-4 py-2 md:hidden">
			<span className="truncate font-semibold">{app.displayName}</span>
			<SidebarTrigger aria-label="Menu" className="size-11" />
		</div>
	);
}

/** The colour mode, who is signed in and the way out. */
function Account({
	status,
}: {
	status: Pick<PageAccess, "username" | "signOutUrl">;
}) {
	return (
		<div className="flex min-w-0 flex-col gap-2 text-sm group-data-[collapsible=icon]:items-center">
			<ModeSwitch />
			<span
				className="px-2 break-all text-muted-foreground group-data-[collapsible=icon]:hidden"
				data-testid="username"
			>
				{status.username}
			</span>
			{status.signOutUrl ? (
				<a
					className={cn(
						buttonVariants({ variant: "outline", size: "sm" }),
						"max-md:min-h-11 group-data-[collapsible=icon]:hidden",
					)}
					href={status.signOutUrl}
				>
					Sign out
				</a>
			) : null}
		</div>
	);
}
