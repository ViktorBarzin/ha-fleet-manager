/**
 * The rules of a rename Request that the pages, the server and the worker
 * share. Client safe: no server imports. A rename Request stores the
 * current slug as `slug` and the new one as `args.to`; once the worker has
 * moved the Site's rows to the new slug, `slug` is the new slug and
 * `args.from` keeps the old one.
 */
import { SLUG_RE, SLUG_RULE } from "./fleet";

/** Why `to` cannot be the new slug of the Site `current`, from the slugs alone; null when it can. */
export function renameSlugRefusal(current: string, to: string): string | null {
	if (to === "") return "Type the new slug.";
	if (!SLUG_RE.test(to)) return `The new slug takes ${SLUG_RULE}.`;
	if (to === current) return `${to} is the Site's current slug.`;
	return null;
}

export interface RenamePair {
	from: string;
	to: string;
}

/** The old and new slug of a stored rename Request, or null for another kind or a row in another shape. */
export function renamePair(row: {
	kind: string;
	slug: string | null;
	args: Record<string, string>;
}): RenamePair | null {
	if (row.kind !== "rename") return null;
	const from = row.args.from ?? row.slug;
	const to = row.args.to;
	if (typeof from !== "string" || typeof to !== "string") return null;
	return { from, to };
}

export function samePair(a: RenamePair, b: RenamePair): boolean {
	return a.from === b.from && a.to === b.to;
}

/** A rename Request as the rules read it. */
export interface RenameRecord extends RenamePair {
	id: number;
	state: string;
	output: string;
	/** The status store has moved the Site's rows to the new slug (`args.from` is set). */
	moved: boolean;
}

const STEP_LINE = /failed at step \d+ \(/;

/**
 * True when a failed rename stopped before it changed anything: the
 * worker refused it or never started it, the CLI stopped at step 1, which
 * only checks that the Box answers, or the CLI refused it before step 1.
 * The CLI prints a "failed at step" line for every failure from step 1 on
 * and exits 1, so exit code 1 with no such line is a refusal before any
 * change (`cannot rename <old> to <new>: ...; nothing changed`, or a
 * Vault read that failed first). Any other failure, a timeout and a
 * stopped worker included, may have changed something.
 */
export function renameChangedNothing(output: string): boolean {
	return (
		/^(?:refused|not run): /.test(output) ||
		/failed at step 1 \(/.test(output) ||
		/cannot rename \S+ to \S+: .*; nothing changed/.test(output) ||
		(/\nexit code 1$/.test(output) && !STEP_LINE.test(output))
	);
}

/**
 * True when the CLI refused a rerun of `pair` because the rename is already
 * through: the new slug is in the site list and no longer records the old
 * one, and the old slug is gone. A Finish rename after the rename was
 * finished elsewhere ends that way.
 */
export function renameAlreadyThrough(
	output: string,
	pair: RenamePair,
): boolean {
	return output.includes(
		`cannot rename ${pair.from} to ${pair.to}: site ${pair.to} is already in the site list and the list does not record it as renamed from ${pair.from}`,
	);
}

/** True when a rename failed after it changed something in the fleet. */
export function renameChangedSomething(record: RenameRecord): boolean {
	return record.state === "failed" && !renameChangedNothing(record.output);
}

/** A rename that ends the attempts of its pair: done, or found already through. */
function endsAttempts(record: RenameRecord): boolean {
	return (
		record.state === "done" ||
		(record.state === "failed" && renameAlreadyThrough(record.output, record))
	);
}

/**
 * The earlier renames of the same pair that `record` continues: those since
 * the last one that ended the pair's attempts (done, or found already
 * through). A Finish rename continues the rename that stopped; a rename of
 * the same pair after a done one starts afresh. Oldest first.
 */
export function earlierAttempts(
	records: readonly RenameRecord[],
	record: RenameRecord,
): RenameRecord[] {
	const earlier: RenameRecord[] = [];
	for (const other of [...records].sort((a, b) => a.id - b.id)) {
		if (other.id >= record.id || !samePair(other, record)) continue;
		if (endsAttempts(other)) earlier.length = 0;
		else earlier.push(other);
	}
	return earlier;
}

/**
 * The renames of `pair` since the last one that ended its attempts (done,
 * or found already through), oldest first; empty when the newest of the
 * pair ended them or the pair has none. `ended` tells the two apart.
 */
export function openAttempts(
	records: readonly RenameRecord[],
	pair: RenamePair,
): { attempts: RenameRecord[]; ended: boolean } {
	const attempts: RenameRecord[] = [];
	let ended = false;
	for (const record of [...records].sort((a, b) => a.id - b.id)) {
		if (!samePair(record, pair)) continue;
		ended = endsAttempts(record);
		if (ended) attempts.length = 0;
		else attempts.push(record);
	}
	return { attempts, ended };
}

/**
 * Renames that failed after changing something, with no later rename of
 * the same pair that is done or found already through: "Finish rename"
 * finishes these (rename.resume). Newest first.
 */
export function unfinishedRenames(
	records: readonly RenameRecord[],
): RenameRecord[] {
	return records
		.filter(
			(record) =>
				renameChangedSomething(record) &&
				!records.some(
					(later) =>
						later.id > record.id &&
						samePair(later, record) &&
						endsAttempts(later),
				),
		)
		.sort((a, b) => b.id - a.id);
}

/**
 * Why a failed rename stopped, from its output: the worker's refusal, the
 * step the CLI stopped at, the CLI's refusal, or else the last line. Null
 * for an empty output.
 */
export function renameStopReason(output: string): string | null {
	const refused = /^refused: (.*)/.exec(output);
	if (refused?.[1]) return refused[1];
	const lines = output
		.split("\n")
		.map((line) => line.trim())
		.filter((line) => line !== "" && !/^exit code \S+$/.test(line));
	const line =
		lines.find((l) => STEP_LINE.test(l)) ??
		lines.find((l) => /cannot rename \S+ to \S+: /.test(l)) ??
		lines.at(-1);
	return line?.replace(/^homelab: /, "") ?? null;
}

/** Why another change must wait for this queued or running rename. */
export function queuedRenameMessage(pair: RenamePair): string {
	return `A rename of ${pair.from} to ${pair.to} is already queued. Wait for it to finish; follow it in History.`;
}
