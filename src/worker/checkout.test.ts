/**
 * syncCheckout against real git repositories in a temporary directory: an
 * "origin" with a master branch and a clone of it that falls behind.
 */
import { beforeEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { syncCheckout } from "./checkout";

let root: string;
let origin: string;
let clone: string;

function git(cwd: string, ...args: string[]): string {
	const proc = Bun.spawnSync(["git", ...args], {
		cwd,
		env: {
			PATH: process.env.PATH ?? "/usr/bin:/bin",
			HOME: root,
			GIT_CONFIG_NOSYSTEM: "1",
			GIT_AUTHOR_NAME: "t",
			GIT_AUTHOR_EMAIL: "t@example.test",
			GIT_COMMITTER_NAME: "t",
			GIT_COMMITTER_EMAIL: "t@example.test",
		},
	});
	if (proc.exitCode !== 0)
		throw new Error(`git ${args.join(" ")}: ${proc.stderr.toString()}`);
	return proc.stdout.toString().trim();
}

function commit(file: string, text: string): string {
	writeFileSync(join(origin, file), text);
	git(origin, "add", file);
	git(origin, "commit", "-q", "-m", `write ${file}`);
	return git(origin, "rev-parse", "HEAD");
}

beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), "fleet-checkout-"));
	origin = join(root, "origin");
	clone = join(root, "clone");
	git(root, "init", "-q", "-b", "master", origin);
	commit("stack.tf", "one\n");
	git(root, "clone", "-q", origin, clone);
});

test("it brings the checkout to the remote branch's newest commit", async () => {
	const newest = commit("stack.tf", "two\n");
	await syncCheckout(clone, "master");
	expect(git(clone, "rev-parse", "HEAD")).toBe(newest);
	expect(readFileSync(join(clone, "stack.tf"), "utf8")).toBe("two\n");
});

test("it drops local edits to tracked files and keeps ignored ones", async () => {
	writeFileSync(join(origin, ".gitignore"), ".terraform/\n");
	git(origin, "add", ".gitignore");
	git(origin, "commit", "-q", "-m", "ignore");
	await syncCheckout(clone, "master");
	writeFileSync(join(clone, "stack.tf"), "edited\n");
	Bun.spawnSync(["mkdir", "-p", join(clone, ".terraform")]);
	writeFileSync(join(clone, ".terraform", "cache"), "kept\n");
	await syncCheckout(clone, "master");
	expect(readFileSync(join(clone, "stack.tf"), "utf8")).toBe("one\n");
	expect(readFileSync(join(clone, ".terraform", "cache"), "utf8")).toBe(
		"kept\n",
	);
});

test("a fetch that fails throws with git's reason", async () => {
	git(clone, "remote", "set-url", "origin", join(root, "missing"));
	await expect(syncCheckout(clone, "master")).rejects.toThrow(
		/git fetch --quiet origin master failed/,
	);
});
