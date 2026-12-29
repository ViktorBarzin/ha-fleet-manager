import type { QueryClient } from "@tanstack/react-query";
import {
	createRootRouteWithContext,
	HeadContent,
	Outlet,
	Scripts,
} from "@tanstack/react-router";
import { colorModeScript } from "@viktorbarzin/ui/mode";
import type { ReactNode } from "react";

import { app } from "#/app.config";
import { Telemetry } from "#/components/telemetry";
import { getTelemetrySettings } from "#/server/telemetry.functions";
import appCss from "../styles.css?url";

interface RouterContext {
	queryClient: QueryClient;
}

export const Route = createRootRouteWithContext<RouterContext>()({
	head: () => ({
		meta: [
			{ charSet: "utf-8" },
			{ name: "viewport", content: "width=device-width, initial-scale=1" },
			{ title: app.displayName },
		],
		links: [
			{ rel: "stylesheet", href: appCss },
			{ rel: "icon", href: "/favicon.ico" },
		],
	}),
	// Telemetry settings, once per document load (sign-in reloads the page).
	loader: () => getTelemetrySettings(),
	staleTime: Number.POSITIVE_INFINITY,
	shellComponent: RootDocument,
	component: Root,
});

function Root() {
	return (
		<>
			<Telemetry settings={Route.useLoaderData()} />
			<Outlet />
		</>
	);
}

/**
 * colorModeScript sets the remembered light or dark mode on <html> before
 * the first paint (mode.no-flash); suppressHydrationWarning is for that
 * attribute. The pages carry data-app-root; the app shows no toasts, so
 * it renders no Toaster.
 */
function RootDocument({ children }: { children: ReactNode }) {
	return (
		<html lang="en" suppressHydrationWarning>
			<head>
				{/* biome-ignore lint/security/noDangerouslySetInnerHtml: the library's constant pre-paint script */}
				<script dangerouslySetInnerHTML={{ __html: colorModeScript }} />
				<HeadContent />
			</head>
			<body>
				{children}
				<Scripts />
			</body>
		</html>
	);
}
