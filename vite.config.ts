import { fileURLToPath } from "node:url";

import tailwindcss from "@tailwindcss/vite";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import viteReact from "@vitejs/plugin-react";
import { nitro } from "nitro/vite";
import { defineConfig } from "vite";

// Bun's built-ins exist only at runtime. Server code may import them; the
// client build has no such entry, so a leak into the browser fails the build.
const bunBuiltins = ["bun", /^bun:/];

export default defineConfig({
	resolve: { tsconfigPaths: true },
	environments: {
		ssr: {
			build: { rolldownOptions: { external: bunBuiltins } },
		},
	},
	plugins: [
		// `vite dev` only. Nitro's dev server hands a request with
		// `Sec-Fetch-Dest: image` to Vite as a static asset unless a Nitro
		// route matches it, and the /api routes are TanStack routes behind
		// Nitro's catch-all, so an <img> of /api/sites/$slug/photo got 404.
		// Dropping the header for /api/ lets Nitro serve it. Listed before
		// nitro() so this middleware runs first.
		{
			name: "api-is-never-an-asset",
			configureServer(server) {
				server.middlewares.use((req, _res, next) => {
					if (req.url?.startsWith("/api/"))
						delete req.headers["sec-fetch-dest"];
					next();
				});
			},
		},
		// Bun preset: `bun .output/server/index.mjs` (ADR-0001, Runtime).
		nitro({
			preset: "bun",
			// Boot steps: JSON console, /metrics port, LISTEN at boot, graceful
			// shutdown (src/server/nitro-plugin.server.ts).
			plugins: [
				fileURLToPath(
					new URL("./src/server/nitro-plugin.server.ts", import.meta.url),
				),
			],
			rollupConfig: {
				external: bunBuiltins,
				// Radix ships "use client" directives, which mean nothing to a server bundle.
				onwarn(
					warning: { code?: string },
					warn: (log: { code?: string }) => void,
				) {
					if (warning.code !== "MODULE_LEVEL_DIRECTIVE") warn(warning);
				},
			},
		}),
		tailwindcss(),
		tanstackStart(),
		viteReact(),
	],
});
