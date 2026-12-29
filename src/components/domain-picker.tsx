/**
 * The domain fields: one Box's domain (its page, Enroll) and the fleet
 * default (Domains). Client safe.
 */

import { Input } from "@viktorbarzin/ui";
import { FormField } from "#/components/fleet";
import {
	ACTIVE,
	boxHostname,
	defaultOptionLabel,
	domainLabel,
	hostname,
	prefixFor,
	SITE_PLACEHOLDER,
} from "#/lib/domains";
import {
	type CloudflareDomain,
	type DomainChoice,
	HOST_PREFIX_RE,
} from "#/lib/fleet";

/**
 * The library Input's classes on a native select. The selects stay native:
 * the library's Select is a Base UI popup, which would change how the
 * Domain and Profile fields behave, and @viktorbarzin/ui 0.1.0 has no
 * NativeSelect (reported upstream as a library gap). This copy goes when the
 * library ships one; select-class.test.tsx fails if Input's classes change.
 */
export const SELECT_CLASS =
	"h-8 w-full min-w-0 rounded-lg border border-input bg-transparent px-2.5 py-1 text-base transition-colors outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:pointer-events-none disabled:cursor-not-allowed disabled:bg-input/50 disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20 md:text-sm dark:bg-input/30 dark:disabled:bg-input/80 dark:aria-invalid:border-destructive/50 dark:aria-invalid:ring-destructive/40";

const PREFIX_ERROR =
	"letters, digits and dashes, starting with a letter or digit";

/** The select's value for "Fleet default". */
const FOLLOW = "";

function Hostname({ children }: { children: string }) {
	return (
		<code className="rounded bg-muted px-1.5 py-0.5 text-sm">{children}</code>
	);
}

function PrefixField({
	value,
	hint,
	onChange,
}: {
	value: string;
	hint: string;
	onChange: (prefix: string) => void;
}) {
	const ok = HOST_PREFIX_RE.test(value);
	return (
		<FormField
			id="host_prefix"
			label="Host prefix"
			hint={hint}
			error={ok ? undefined : PREFIX_ERROR}
		>
			<Input
				id="host_prefix"
				value={value}
				aria-invalid={!ok}
				onChange={(e) => onChange(e.target.value.trim())}
			/>
		</FormField>
	);
}

/**
 * A Box's domain: "Fleet default (...)" first, then each active domain.
 * `value` null follows the default; an own domain shows the optional host
 * prefix. `current` is the Box's own domain now: picking it again brings
 * back its prefix. An empty `slug` shows `<site>`.
 */
export function BoxDomainFields({
	value,
	onChange,
	available,
	fleetDefault,
	slug,
	current = null,
}: {
	value: DomainChoice | null;
	onChange: (value: DomainChoice | null) => void;
	available: readonly CloudflareDomain[];
	fleetDefault: DomainChoice | null;
	slug: string;
	current?: DomainChoice | null;
}) {
	const active = available.filter((zone) => zone.status === ACTIVE);
	// The Box's own domain, when it is no longer active, stays shown, disabled.
	const stale =
		value !== null && !active.some((zone) => zone.domain === value.domain)
			? value.domain
			: null;
	const staleZone = available.find((zone) => zone.domain === stale);
	const shown = boxHostname(value, fleetDefault, slug || SITE_PLACEHOLDER);
	return (
		<>
			<FormField id="domain" label="Domain">
				<select
					id="domain"
					value={value?.domain ?? FOLLOW}
					onChange={(e) =>
						onChange(
							e.target.value === FOLLOW
								? null
								: {
										domain: e.target.value,
										host_prefix: prefixFor(e.target.value, current),
									},
						)
					}
					className={SELECT_CLASS}
				>
					<option value={FOLLOW}>{defaultOptionLabel(fleetDefault)}</option>
					{active.map((zone) => (
						<option key={zone.domain} value={zone.domain}>
							{zone.domain}
						</option>
					))}
					{stale === null ? null : (
						<option value={stale} disabled>
							{staleZone ? domainLabel(staleZone) : `${stale} (not listed)`}
						</option>
					)}
				</select>
			</FormField>
			{value === null ? null : (
				<PrefixField
					value={value.host_prefix}
					hint="Optional. Put before the site name, for example ha-"
					onChange={(host_prefix) => onChange({ ...value, host_prefix })}
				/>
			)}
			<p className="text-sm" data-testid="box-preview">
				{shown === null ? (
					"No fleet default yet. Pick a domain, or set the default on Domains."
				) : (
					<>
						The Box will be reached at <Hostname>{shown}</Hostname>
					</>
				)}
			</p>
		</>
	);
}

/** The fleet default: every listed domain (one not active is disabled), the optional host prefix and a preview. */
export function DefaultDomainFields({
	value,
	onChange,
	available,
	fleetDefault,
}: {
	value: DomainChoice;
	onChange: (value: DomainChoice) => void;
	available: readonly CloudflareDomain[];
	fleetDefault: DomainChoice | null;
}) {
	return (
		<>
			<FormField id="domain" label="Domain">
				<select
					id="domain"
					value={value.domain}
					onChange={(e) =>
						onChange({
							domain: e.target.value,
							host_prefix: prefixFor(e.target.value, fleetDefault),
						})
					}
					className={SELECT_CLASS}
				>
					{available.map((zone) => (
						<option
							key={zone.domain}
							value={zone.domain}
							disabled={zone.status !== ACTIVE}
						>
							{domainLabel(zone)}
						</option>
					))}
				</select>
			</FormField>
			<PrefixField
				value={value.host_prefix}
				hint="Optional. Put before the site name, for example fleet-"
				onChange={(host_prefix) => onChange({ ...value, host_prefix })}
			/>
			<p className="text-sm" data-testid="preview">
				Boxes that follow the default will be reached at{" "}
				<Hostname>{hostname(value, SITE_PLACEHOLDER)}</Hostname>
			</p>
		</>
	);
}
