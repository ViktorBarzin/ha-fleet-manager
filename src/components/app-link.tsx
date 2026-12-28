import { Link } from "@tanstack/react-router";
import type { LinkComponent } from "@viktorbarzin/ui/shell";

/**
 * The router's Link in the shape the library's App shell takes: it never
 * imports the router, so the app passes this in.
 */
export const AppLink: LinkComponent = ({ to, ...props }) => (
	<Link to={to} {...props} />
);
