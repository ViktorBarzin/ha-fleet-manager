/**
 * The Profile dropdown: the profiles the fleet repo has, never free text,
 * so a typo cannot reach the CLI. Client safe.
 */
import { NativeSelect, NativeSelectOption } from "@viktorbarzin/ui";
import { FormField } from "#/components/fleet";
import { notLoadedMessage, type ProfileList } from "#/lib/profiles";

/** `list` undefined is still loading. */
export function ProfileField({
	list,
	value,
	onChange,
	error,
}: {
	list: ProfileList | undefined;
	value: string;
	onChange: (profile: string) => void;
	error?: string | undefined;
}) {
	const profiles = list?.ok ? list.profiles : [];
	const failed = list?.ok === false ? notLoadedMessage(list.reason) : undefined;
	return (
		<FormField
			id="profile"
			label="Profile"
			hint="The kind of hardware: a file under profiles/ in the fleet repo."
			error={error ?? failed}
		>
			<NativeSelect
				id="profile"
				value={value}
				onChange={(e) => onChange(e.target.value)}
				disabled={profiles.length === 0}
				aria-invalid={Boolean(error ?? failed)}
				className="w-full"
			>
				{list === undefined ? (
					<NativeSelectOption value="">Loading the list</NativeSelectOption>
				) : null}
				{profiles.map((profile) => (
					<NativeSelectOption key={profile} value={profile}>
						{profile}
					</NativeSelectOption>
				))}
			</NativeSelect>
		</FormField>
	);
}
