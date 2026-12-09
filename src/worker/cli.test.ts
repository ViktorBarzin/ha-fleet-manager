import { expect, test } from "bun:test";
import { chmod, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { runCli } from "./cli";

test("stored output carries no terminal colour codes", async () => {
	const dir = await mkdtemp(join(tmpdir(), "cli-test-"));
	const bin = join(dir, "colourful");
	await writeFile(
		bin,
		"#!/bin/sh\nprintf '\\033[0;36mtofu: \\033[0m\\033[1mApply complete!\\033[0m\\n'\n",
	);
	await chmod(bin, 0o755);
	const result = await runCli(
		{ argv: [bin], stdin: null },
		{ env: {}, timeoutMs: 5_000 },
	);
	expect(result.code).toBe(0);
	expect(result.output).toBe("tofu: Apply complete!\n");
});
