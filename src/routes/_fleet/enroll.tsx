import { useMutation, useQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { CLIENT_ID_HEADER, clientId } from "@viktorbarzin/realtime/client";
import { type FormEvent, useState } from "react";

import { BoxDomainFields } from "#/components/domain-picker";
import { ErrorNote, Field, Section } from "#/components/fleet";
import { ProfileField } from "#/components/profile-field";
import { Button } from "#/components/ui/button";
import { Input } from "#/components/ui/input";
import {
	DEFAULT_TIMEZONE,
	type DomainChoice,
	type EnrollInput,
	enrollInput,
	MAX_LOCATION,
	type PlanInput,
	planInput,
	SLUG_RE,
} from "#/lib/fleet";
import { preselectProfile } from "#/lib/profiles";
import { fleetKeys } from "#/lib/query-keys";
import {
	enrollSite,
	getDomains,
	getProfiles,
	planSite,
} from "#/server/fleet.functions";

/**
 * Enroll a Box for a Site: allow-list its Service tag so it installs itself
 * on its next USB boot. The install window is 30 days.
 */
export const Route = createFileRoute("/_fleet/enroll")({
	component: EnrollPage,
});

type Form = Record<Exclude<keyof EnrollInput, "own_domain">, string>;
/** `profile` empty: the preselected one (preselectProfile). */
const EMPTY: Form = {
	slug: "",
	service_tag: "",
	profile: "",
	location: "",
	timezone: DEFAULT_TIMEZONE,
};

function EnrollPage() {
	const [form, setForm] = useState<Form>(EMPTY);
	// Null: the Box follows the fleet default.
	const [ownDomain, setOwnDomain] = useState<DomainChoice | null>(null);
	const [errors, setErrors] = useState<Partial<Record<keyof Form, string>>>({});
	const domains = useQuery({
		queryKey: fleetKeys.domains,
		queryFn: () => getDomains(),
	});
	const profiles = useQuery({
		queryKey: fleetKeys.profiles,
		queryFn: () => getProfiles(),
	});
	const profileList = profiles.data?.ok ? profiles.data.profiles : [];
	const profile = preselectProfile(profileList, form.profile || null);
	// An empty Service tag saves the Site as planned; the tag comes later.
	const enroll = useMutation({
		mutationFn: async (
			data:
				| { planned: false; input: EnrollInput }
				| { planned: true; input: PlanInput },
		) => {
			const headers = { [CLIENT_ID_HEADER]: clientId() };
			if (data.planned) await planSite({ data: data.input, headers });
			else await enrollSite({ data: data.input, headers });
			return { slug: data.input.slug, planned: data.planned };
		},
		onSuccess: () => {
			setForm(EMPTY);
			setOwnDomain(null);
		},
	});

	function set(field: keyof Form, value: string) {
		setForm((old) => ({ ...old, [field]: value }));
		setErrors((old) => ({ ...old, [field]: undefined }));
	}

	function submit(event: FormEvent) {
		event.preventDefault();
		const planned = form.service_tag.trim() === "";
		const values = { ...form, profile, own_domain: ownDomain };
		const parsed = planned
			? planInput.safeParse(values)
			: enrollInput.safeParse(values);
		if (!parsed.success) {
			const next: Partial<Record<keyof Form, string>> = {};
			for (const issue of parsed.error.issues) {
				// The domain fields show their own errors.
				const field = issue.path[0];
				if (field !== "own_domain") next[field as keyof Form] ??= issue.message;
			}
			setErrors(next);
			return;
		}
		if (planned)
			enroll.mutate({ planned: true, input: planInput.parse(values) });
		else enroll.mutate({ planned: false, input: enrollInput.parse(values) });
	}

	return (
		<main className="flex max-w-xl flex-col gap-4">
			<Section title="Enroll a Box">
				<p className="text-sm text-muted-foreground">
					The Box installs itself on its next USB boot, within 30 days. Its HA
					admin login and Installer login appear on the Site page once the
					enrollment ran. No Service tag yet? Leave it empty: the Site is saved
					as planned, and you enroll it from its page when the photo of the
					label arrives.
				</p>
				<form className="flex flex-col gap-3" onSubmit={submit} noValidate>
					<Field
						id="slug"
						label="Site"
						hint="A short neutral code, never the client's name: a-z, 0-9 and -."
						error={errors.slug}
					>
						<Input
							id="slug"
							value={form.slug}
							placeholder="site-1"
							onChange={(e) => set("slug", e.target.value)}
							aria-invalid={Boolean(errors.slug)}
						/>
					</Field>
					<Field
						id="service_tag"
						label="Service tag"
						hint="The serial on the Box's label, 5 to 20 letters and digits. Empty saves the Site as planned."
						error={errors.service_tag}
					>
						<Input
							id="service_tag"
							value={form.service_tag}
							placeholder="ABC1234"
							onChange={(e) => set("service_tag", e.target.value)}
							aria-invalid={Boolean(errors.service_tag)}
						/>
					</Field>
					<ProfileField
						list={profiles.data}
						value={profile}
						onChange={(value) => set("profile", value)}
						error={errors.profile}
					/>
					<Field
						id="location"
						label="Location"
						hint={`Where the Site is; private. At most ${MAX_LOCATION} characters.`}
						error={errors.location}
					>
						<textarea
							id="location"
							value={form.location}
							maxLength={MAX_LOCATION}
							rows={2}
							onChange={(e) => set("location", e.target.value)}
							className="rounded-md border border-input bg-transparent px-3 py-1.5 text-sm shadow-xs outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50"
						/>
					</Field>
					<Field id="timezone" label="Time zone" error={errors.timezone}>
						<Input
							id="timezone"
							value={form.timezone}
							onChange={(e) => set("timezone", e.target.value)}
							aria-invalid={Boolean(errors.timezone)}
						/>
					</Field>
					<BoxDomainFields
						value={ownDomain}
						onChange={setOwnDomain}
						available={domains.data?.available ?? []}
						fleetDefault={domains.data?.default ?? null}
						slug={SLUG_RE.test(form.slug) ? form.slug : ""}
					/>
					{domains.data === null ? (
						<p
							className="text-xs text-muted-foreground"
							data-testid="not-loaded"
						>
							The domain list is not loaded yet, so the Box follows the fleet
							default.
						</p>
					) : null}
					<Button
						type="submit"
						className="self-start"
						disabled={enroll.isPending || profileList.length === 0}
					>
						{form.service_tag.trim() === "" ? "Save as planned" : "Enroll"}
					</Button>
				</form>
				{enroll.data?.planned ? (
					<output className="text-sm" data-testid="plan-saved">
						Saved as planned. Enter the Service tag on{" "}
						<Link
							to="/sites/$slug"
							params={{ slug: enroll.data.slug }}
							className="underline"
						>
							its page
						</Link>{" "}
						when it arrives.
					</output>
				) : enroll.isSuccess ? (
					<output className="text-sm" data-testid="enroll-queued">
						Enrollment queued. Follow it on{" "}
						<Link
							to="/sites/$slug"
							params={{ slug: enroll.data.slug }}
							className="underline"
						>
							the Site's page
						</Link>
						.
					</output>
				) : null}
				<ErrorNote error={enroll.error} />
			</Section>
		</main>
	);
}
