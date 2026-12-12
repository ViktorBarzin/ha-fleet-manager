/** A Site's photo: the card on the Site page and the thumbnail on the Fleet list. Client-safe. */
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { CLIENT_ID_HEADER, clientId } from "@viktorbarzin/realtime/client";
import { useRef, useState } from "react";

import { ErrorNote, Section } from "#/components/fleet";
import { Button } from "#/components/ui/button";
import { photoApiUrl, photoUrl } from "#/lib/photo";
import { shrinkPicture } from "#/lib/photo-resize";
import { fleetKeys } from "#/lib/query-keys";

const THUMB_BOX = "size-10 shrink-0 rounded";

/**
 * The Fleet list's thumbnail (photo.fleet-thumbnail), or an empty spot of
 * the same size when the Site has no photo, so the columns stay aligned.
 */
export function SiteThumb({
	slug,
	version,
}: {
	slug: string;
	version: number | undefined;
}) {
	if (version === undefined)
		return (
			<span
				aria-hidden
				className={`block ${THUMB_BOX} bg-muted`}
				data-testid="site-thumb-empty"
			/>
		);
	return (
		<img
			src={photoUrl(slug, version, "thumb")}
			alt=""
			width={40}
			height={40}
			loading="lazy"
			className={`block ${THUMB_BOX} border object-cover`}
			data-testid="site-thumb"
		/>
	);
}

/** The server's reason from its error envelope, or the status when the body has none. */
async function refusal(res: Response): Promise<string> {
	try {
		const body: unknown = await res.json();
		if (
			typeof body === "object" &&
			body !== null &&
			"error" in body &&
			typeof body.error === "object" &&
			body.error !== null &&
			"message" in body.error &&
			typeof body.error.message === "string"
		)
			return body.error.message;
	} catch {
		// Not JSON: fall through to the status.
	}
	return `The server answered ${res.status}.`;
}

/**
 * The Site page's Photo card: the photo large, or a note that there is none;
 * Add photo or Replace photo opens the file picker, which on a phone also
 * offers the camera. The picture is shrunk here, then sent.
 */
export function SitePhotoCard({
	slug,
	version,
}: {
	slug: string;
	version: number | null;
}) {
	const input = useRef<HTMLInputElement>(null);
	// The version whose delete is being confirmed, so a confirm never carries
	// over to a photo added after it (here or in another tab).
	const [confirmingVersion, setConfirmingVersion] = useState<number | null>(
		null,
	);
	const confirming = version !== null && confirmingVersion === version;
	const queryClient = useQueryClient();
	const url = photoApiUrl(slug);
	// Realtime skips the tab that wrote, so this tab refetches here.
	const refetch = () =>
		queryClient.invalidateQueries({ queryKey: fleetKeys.sites });
	const save = useMutation({
		mutationFn: async (file: File) => {
			const { photo, thumb } = await shrinkPicture(file);
			const form = new FormData();
			form.append("photo", photo, "photo.jpg");
			form.append("thumb", thumb, "thumb.jpg");
			const res = await fetch(url, {
				method: "PUT",
				body: form,
				headers: { [CLIENT_ID_HEADER]: clientId() },
			});
			if (!res.ok) throw new Error(await refusal(res));
		},
		onSuccess: () => {
			setConfirmingVersion(null);
			return refetch();
		},
	});
	const remove = useMutation({
		mutationFn: async () => {
			const res = await fetch(url, {
				method: "DELETE",
				headers: { [CLIENT_ID_HEADER]: clientId() },
			});
			if (!res.ok) throw new Error(await refusal(res));
		},
		onSuccess: () => {
			setConfirmingVersion(null);
			return refetch();
		},
	});
	const busy = save.isPending || remove.isPending;

	return (
		<Section
			title="Site photo"
			actions={
				<div className="flex flex-wrap gap-2">
					<input
						ref={input}
						type="file"
						accept="image/*"
						hidden
						aria-label="Photo file"
						data-testid="photo-input"
						onChange={(event) => {
							const file = event.target.files?.[0];
							// Clear it, so picking the same file again still sends it.
							event.target.value = "";
							if (file) {
								remove.reset();
								save.mutate(file);
							}
						}}
					/>
					<Button
						variant="outline"
						size="sm"
						disabled={busy}
						onClick={() => {
							setConfirmingVersion(null);
							input.current?.click();
						}}
					>
						{save.isPending
							? "Saving..."
							: version === null
								? "Add photo"
								: "Replace photo"}
					</Button>
					{version === null ? null : (
						<Button
							variant="outline"
							size="sm"
							disabled={busy || confirming}
							onClick={() => {
								save.reset();
								setConfirmingVersion(version);
							}}
						>
							Delete photo
						</Button>
					)}
				</div>
			}
		>
			{/* Feedback sits next to the buttons, above a photo up to 384 px tall, so it shows without a scroll. */}
			{confirming ? (
				<div
					className="flex flex-wrap items-center gap-2 text-sm"
					data-testid="delete-photo-confirm"
				>
					<span>Delete the photo of {slug}?</span>
					<Button
						variant="destructive"
						size="sm"
						disabled={remove.isPending}
						onClick={() => remove.mutate()}
					>
						{remove.isPending ? "Deleting..." : "Delete"}
					</Button>
					<Button
						variant="ghost"
						size="sm"
						disabled={remove.isPending}
						onClick={() => setConfirmingVersion(null)}
					>
						Keep it
					</Button>
				</div>
			) : null}
			<ErrorNote error={save.error ?? remove.error} />
			{version === null ? (
				<p className="text-sm text-muted-foreground" data-testid="no-photo">
					No photo yet. A photo of the place, such as the shop front or the
					cabinet the Box sits in, helps tell the Sites apart.
				</p>
			) : (
				<img
					src={photoUrl(slug, version)}
					alt={`The Site ${slug}`}
					className="max-h-96 w-auto max-w-full self-start rounded-md border object-contain"
					data-testid="site-photo"
				/>
			)}
		</Section>
	);
}
