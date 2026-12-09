/** Light and Dark, side by side; the one in use is pressed. */
import { useEffect, useState } from "react";

import { applyTheme, currentTheme, type Theme } from "#/lib/theme";
import { cn } from "#/lib/utils";

const OPTIONS: { theme: Theme; label: string }[] = [
	{ theme: "light", label: "Light" },
	{ theme: "dark", label: "Dark" },
];

export function ThemeSwitch() {
	const [theme, setTheme] = useState<Theme>("light");
	// The head script set the class before React ran; read it after hydration.
	useEffect(() => setTheme(currentTheme()), []);
	return (
		<span className="inline-flex rounded-md border p-0.5 text-xs">
			{OPTIONS.map((option) => (
				<button
					key={option.theme}
					type="button"
					aria-pressed={theme === option.theme}
					onClick={() => {
						applyTheme(option.theme);
						setTheme(option.theme);
					}}
					className={cn(
						"rounded px-2 py-0.5",
						theme === option.theme
							? "bg-foreground text-background"
							: "text-muted-foreground hover:text-foreground",
					)}
				>
					{option.label}
				</button>
			))}
		</span>
	);
}
