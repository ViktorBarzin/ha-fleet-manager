import { createFileRoute, Link } from "@tanstack/react-router";

import { Section } from "#/components/fleet";
import { cn } from "#/lib/utils";

/** How a Box goes from a name to Live, and how the parts talk to each other. */
export const Route = createFileRoute("/_fleet/how")({
	component: HowPage,
});

type Who = "Fleet admin" | "Installer" | "Box" | "Worker";

const WHO_TONE: Record<Who, string> = {
	"Fleet admin":
		"bg-violet-100 text-violet-900 dark:bg-violet-950 dark:text-violet-200",
	Installer: "bg-sky-100 text-sky-900 dark:bg-sky-950 dark:text-sky-200",
	Box: "bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-200",
	Worker:
		"bg-emerald-100 text-emerald-900 dark:bg-emerald-950 dark:text-emerald-200",
};

const STEPS: {
	n: number;
	title: string;
	who: Who;
	what: string;
	time: string;
	shows: string;
}[] = [
	{
		n: 1,
		title: "Service tag",
		who: "Fleet admin",
		what: "Name the Site on Enroll. Without a Service tag it is saved as planned. The Installer sends a photo of the label on the Box; type the tag on the Site's page.",
		time: "until the photo arrives",
		shows: "Waiting for the Service tag",
	},
	{
		n: 2,
		title: "Enrolled",
		who: "Worker",
		what: "Makes the Cloudflare tunnel and hostname, the VPN key, the logins and the boot entry. The install window opens for 30 days.",
		time: "about 2 min",
		shows: "Enrolling",
	},
	{
		n: 3,
		title: "Booted from the stick",
		who: "Installer",
		what: "Sets the BIOS as the USB stick page says, plugs in the USB stick, network cable, RS485 adapter and power, and turns the Box on. The install needs a line of 50 Mbit/s.",
		time: "when the Installer is on site",
		shows: "Waiting for the Box to boot from the stick",
	},
	{
		n: 4,
		title: "Installed",
		who: "Box",
		what: "The boot server tells the Box to install. Ubuntu and Home Assistant install by themselves; the Box takes its own keys.",
		time: "12 to 24 min on the test Box",
		shows: "Installing",
	},
	{
		n: 5,
		title: "Configured",
		who: "Box",
		what: "The Box boots from its disk, joins the VPN and applies the signed fleet configuration.",
		time: "about 12 min on the test Box",
		shows: "First boot and configuration",
	},
	{
		n: 6,
		title: "Live",
		who: "Worker",
		what: "Every 10 minutes the worker asks the Box for its status over the VPN. Online with a good last apply is Live. Hand the logins to the Installer.",
		time: "within 10 min",
		shows: "Joining the VPN, then Live",
	},
];

function WhoBadge({ who }: { who: Who }) {
	return (
		<span
			className={cn(
				"inline-flex rounded px-1.5 py-0.5 text-xs font-medium",
				WHO_TONE[who],
			)}
		>
			{who}
		</span>
	);
}

function HowPage() {
	return (
		<main className="flex flex-col gap-4">
			<div>
				<h2 className="text-lg font-semibold">How it works</h2>
				<p className="text-sm text-muted-foreground">
					Every Site goes through six steps. The{" "}
					<Link to="/" className="underline">
						Fleet
					</Link>{" "}
					list shows the step each Site is on; its page shows each step's time.
					A whole install takes about 35 minutes after the Box first boots.
				</p>
			</div>

			<Section title="The steps">
				<ol
					className="grid gap-3 md:grid-cols-2 xl:grid-cols-3"
					data-testid="how-steps"
				>
					{STEPS.map((step) => (
						<li
							key={step.n}
							className="flex flex-col gap-2 rounded-lg border p-3"
						>
							<div className="flex items-center gap-2">
								<span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-foreground text-xs font-semibold text-background">
									{step.n}
								</span>
								<span className="font-medium">{step.title}</span>
								<span className="ml-auto">
									<WhoBadge who={step.who} />
								</span>
							</div>
							<p className="text-sm">{step.what}</p>
							<dl className="mt-auto grid grid-cols-[max-content_1fr] gap-x-3 text-xs text-muted-foreground">
								<dt>Takes</dt>
								<dd>{step.time}</dd>
								<dt>Fleet shows</dt>
								<dd>{step.shows}</dd>
							</dl>
						</li>
					))}
				</ol>
				<p className="text-sm text-muted-foreground">
					A red Stage needs a look: Enroll failed, the install window ended, the
					install failed, the Box is offline, or its last apply failed. The
					Site's page says what to do.
				</p>
			</Section>

			<Section title="How the parts connect">
				<div className="overflow-x-auto">
					<PartsDiagram />
				</div>
				<ul className="grid gap-1 text-sm text-muted-foreground md:grid-cols-2">
					<li>The web app only writes Requests. It holds no keys.</li>
					<li>The worker holds the keys and runs each Request.</li>
					<li>A Box talks to the boot server only when it boots.</li>
					<li>
						The worker reaches each Box over the VPN; a Box cannot reach us.
					</li>
				</ul>
			</Section>

			<Section title="Reaching the Boxes on a client's domain">
				<ol className="list-decimal space-y-1 pl-5 text-sm">
					<li>The client creates a free Cloudflare account.</li>
					<li>
						The client buys the domain there, or adds a domain they own and
						switches its nameservers to Cloudflare.
					</li>
					<li>
						Under Manage Account &gt; Members, the client invites Viktor's
						Cloudflare login as an Administrator.
					</li>
					<li>
						Once Viktor accepts, the domain appears in the lists. It can be
						picked once Cloudflare shows it as active.
					</li>
					<li>
						Give it to one Box on that Box's page, or make it the fleet default
						on{" "}
						<Link to="/connections" className="underline">
							Connections
						</Link>
						. Every Box without a domain of its own follows the default.
					</li>
				</ol>
			</Section>
		</main>
	);
}

/** Boxes and arrows, in the page's own colours so it reads in light and dark. */
function PartsDiagram() {
	const box = "fill-background stroke-foreground/40";
	const label = "fill-foreground text-[13px] font-medium";
	const note = "fill-muted-foreground text-[11px]";
	const line = "stroke-foreground/50";
	return (
		<svg
			viewBox="0 0 880 310"
			className="w-full min-w-[720px] max-w-4xl"
			role="img"
			aria-label="The Fleet admin uses the web app, which writes Requests. The worker runs them against Vault, Cloudflare and the boot server, and talks to each Box over the VPN. Each Box asks the boot server what to do when it boots, and clients reach it through its Cloudflare tunnel."
			data-testid="parts-diagram"
		>
			<defs>
				<marker
					id="arrow"
					viewBox="0 0 10 10"
					refX="9"
					refY="5"
					markerWidth="7"
					markerHeight="7"
					orient="auto-start-reverse"
				>
					<path d="M0,0 L10,5 L0,10 z" className="fill-foreground/60" />
				</marker>
			</defs>

			{/* row 1: who asks, and the chain that does the work */}
			<rect x="10" y="20" width="140" height="56" rx="8" className={box} />
			<text x="80" y="44" textAnchor="middle" className={label}>
				Fleet admin
			</text>
			<text x="80" y="62" textAnchor="middle" className={note}>
				Viktor, Emo
			</text>

			<rect x="190" y="20" width="150" height="56" rx="8" className={box} />
			<text x="265" y="44" textAnchor="middle" className={label}>
				Web app
			</text>
			<text x="265" y="62" textAnchor="middle" className={note}>
				ha-fleet.viktorbarzin.me
			</text>

			<rect x="380" y="20" width="130" height="56" rx="8" className={box} />
			<text x="445" y="44" textAnchor="middle" className={label}>
				Requests
			</text>
			<text x="445" y="62" textAnchor="middle" className={note}>
				Postgres
			</text>

			<rect x="550" y="20" width="150" height="56" rx="8" className={box} />
			<text x="625" y="44" textAnchor="middle" className={label}>
				Worker
			</text>
			<text x="625" y="62" textAnchor="middle" className={note}>
				holds the keys
			</text>

			<rect x="740" y="28" width="130" height="40" rx="8" className={box} />
			<text x="805" y="53" textAnchor="middle" className={label}>
				Vault
			</text>

			<line
				x1="150"
				y1="48"
				x2="188"
				y2="48"
				className={line}
				markerEnd="url(#arrow)"
			/>
			<line
				x1="340"
				y1="48"
				x2="378"
				y2="48"
				className={line}
				markerEnd="url(#arrow)"
			/>
			<line
				x1="510"
				y1="48"
				x2="548"
				y2="48"
				className={line}
				markerEnd="url(#arrow)"
			/>
			<line
				x1="700"
				y1="48"
				x2="738"
				y2="48"
				className={line}
				markerEnd="url(#arrow)"
			/>

			{/* row 2: what the worker changes */}
			<rect x="190" y="120" width="150" height="40" rx="8" className={box} />
			<text x="265" y="145" textAnchor="middle" className={label}>
				Boot server
			</text>
			<rect x="550" y="120" width="150" height="40" rx="8" className={box} />
			<text x="625" y="145" textAnchor="middle" className={label}>
				Cloudflare
			</text>

			<line
				x1="552"
				y1="72"
				x2="342"
				y2="124"
				className={line}
				markerEnd="url(#arrow)"
			/>
			<line
				x1="625"
				y1="76"
				x2="625"
				y2="118"
				className={line}
				markerEnd="url(#arrow)"
			/>

			{/* row 3: the Box, and the people who use it */}
			<rect
				x="300"
				y="230"
				width="220"
				height="70"
				rx="8"
				className="fill-amber-50 stroke-amber-600 dark:fill-amber-950"
			/>
			<text x="410" y="256" textAnchor="middle" className={label}>
				Box at the Site
			</text>
			<text x="410" y="274" textAnchor="middle" className={note}>
				Ubuntu with Home Assistant
			</text>
			<text x="410" y="290" textAnchor="middle" className={note}>
				applies the fleet configuration
			</text>

			<rect x="700" y="230" width="170" height="70" rx="8" className={box} />
			<text x="785" y="256" textAnchor="middle" className={label}>
				Clients, Installer
			</text>
			<text x="785" y="274" textAnchor="middle" className={note}>
				open https://site.domain
			</text>
			<text x="785" y="290" textAnchor="middle" className={note}>
				HA login
			</text>

			{/* Box asks the boot server what to do, at each boot */}
			<line
				x1="330"
				y1="228"
				x2="285"
				y2="162"
				className={line}
				markerEnd="url(#arrow)"
			/>
			<text x="290" y="196" textAnchor="end" className={note}>
				at boot: install,
			</text>
			<text x="290" y="210" textAnchor="end" className={note}>
				or start from disk?
			</text>

			{/* the worker reaches the Box over the VPN */}
			<path
				d="M 595 76 C 520 130, 470 180, 450 228"
				fill="none"
				className={line}
				strokeDasharray="5 4"
				markerEnd="url(#arrow)"
			/>
			<text x="478" y="146" textAnchor="end" className={note}>
				VPN: status every
			</text>
			<text x="478" y="160" textAnchor="end" className={note}>
				10 min, apply config now
			</text>

			{/* clients reach the Box through its tunnel */}
			<line
				x1="760"
				y1="228"
				x2="690"
				y2="162"
				className={line}
				markerEnd="url(#arrow)"
			/>
			<path
				d="M 600 162 C 590 200, 560 220, 522 240"
				fill="none"
				className={line}
				markerEnd="url(#arrow)"
			/>
			<text x="592" y="214" className={note}>
				tunnel
			</text>
		</svg>
	);
}
