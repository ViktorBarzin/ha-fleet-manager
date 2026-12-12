/**
 * The Installer page's view of the Fleet: each Site in one of four words,
 * with no Service tag, login or log. Client safe: no server imports.
 */
import type { Row } from "./fleet-rows";
import { STEPS } from "./stages";

export type InstallerState = "works" | "installing" | "offline" | "needs_look";

export interface InstallerSite {
	/** The Site's Location, or its slug when it has none. */
	location: string;
	state: InstallerState;
	/** Since when the Site is in this state, when known. */
	since: string | null;
	/** The Site's Home Assistant, once its Box has a hostname. */
	url: string | null;
	/** The first step not done yet, 1-based; `steps` once Live. */
	step: number;
	steps: number;
}

function installerState(row: Row): InstallerState {
	const { stage } = row;
	if (stage.state === "done") return "works";
	if (stage.state === "problem")
		return stage.offline ? "offline" : "needs_look";
	return "installing";
}

/** The rows in the Fleet's order. `locations` is keyed by Service tag. */
export function installerSites(
	rows: Row[],
	locations: Map<string, string>,
): InstallerSite[] {
	return rows.map((row) => {
		const location =
			row.plan?.location ||
			(row.serial ? locations.get(row.serial) : undefined) ||
			row.slug;
		const hostname = row.status?.hostname ?? "";
		return {
			location,
			state: installerState(row),
			since: row.stage.since,
			url: hostname === "" ? null : `https://${hostname}`,
			step: STEPS.findIndex((s) => s.id === row.stage.step) + 1,
			steps: STEPS.length,
		};
	});
}
