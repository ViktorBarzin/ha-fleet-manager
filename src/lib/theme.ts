/**
 * Light or dark, picked per browser and kept in localStorage. Light unless
 * the person picked Dark: the system setting does not decide.
 */
export type Theme = "light" | "dark";

export const THEME_KEY = "ha-fleet-theme";

/** Runs in <head> before the first paint, so a dark page never flashes light. */
export const THEME_SCRIPT = `try{if(localStorage.getItem(${JSON.stringify(THEME_KEY)})==="dark")document.documentElement.classList.add("dark")}catch(e){}`;

export function currentTheme(): Theme {
	return document.documentElement.classList.contains("dark") ? "dark" : "light";
}

export function applyTheme(theme: Theme): void {
	document.documentElement.classList.toggle("dark", theme === "dark");
	try {
		localStorage.setItem(THEME_KEY, theme);
	} catch {
		// Storage off: the choice lasts until the page reloads.
	}
}
