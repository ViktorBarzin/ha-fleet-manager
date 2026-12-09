/**
 * The infra checkout the CLI runs in (HOMELAB_CWD). Before each Request the
 * worker brings it to the newest commit of the remote branch, so an apply
 * never runs stale code. `reset --hard` keeps the git-crypt filter that the
 * pod's init step set up, so the secret files stay readable, and it leaves
 * ignored files alone, so `.terraform` and its providers survive.
 */

const GIT_TIMEOUT_MS = 120_000;

async function git(cwd: string, args: string[]): Promise<void> {
	const proc = Bun.spawn(["git", ...args], {
		cwd,
		stdin: "ignore",
		stdout: "pipe",
		stderr: "pipe",
		timeout: GIT_TIMEOUT_MS,
	});
	const [code, stderr] = await Promise.all([
		proc.exited,
		new Response(proc.stderr).text(),
	]);
	if (code !== 0)
		throw new Error(
			`git ${args.join(" ")} failed (exit ${code}): ${stderr.trim().split("\n").slice(-3).join(" ")}`,
		);
}

/** Fetch `branch` from origin and reset the checkout at `cwd` to it. */
export async function syncCheckout(cwd: string, branch: string): Promise<void> {
	await git(cwd, ["fetch", "--quiet", "origin", branch]);
	await git(cwd, ["reset", "--hard", "--quiet", `origin/${branch}`]);
}
