import { describe, expect, test } from "bun:test";

import { parseProfileList, preselectProfile, profileRefusal } from "./profiles";

/** One entry of Forgejo's contents listing, as the API answers it. */
function entry(name: string, type = "file") {
	return {
		name,
		path: `profiles/${name}`,
		type,
		size: 100,
		sha: "0123456789abcdef0123456789abcdef01234567",
	};
}

describe("parseProfileList", () => {
	test("keeps the .yml files without the extension, sorted", () => {
		expect(
			parseProfileList([entry("wyse-5070.yml"), entry("sim-qemu.yml")]),
		).toEqual(["sim-qemu", "wyse-5070"]);
	});

	test("skips other files, folders and names the CLI would refuse", () => {
		expect(
			parseProfileList([
				entry("README.md"),
				entry("old.yaml"),
				entry("drafts.yml", "dir"),
				entry("link.yml", "symlink"),
				entry(".hidden.yml"),
				entry("Upper.yml"),
				entry(".yml"),
				entry("nuc-12.yml"),
			]),
		).toEqual(["nuc-12"]);
	});

	test("anything but a listing is null", () => {
		expect(parseProfileList({ message: "not found" })).toBeNull();
		expect(parseProfileList(null)).toBeNull();
		expect(parseProfileList([{ name: 3 }])).toBeNull();
	});
});

describe("preselectProfile", () => {
	test("starts on wyse-5070, the real hardware, when it is listed", () => {
		expect(preselectProfile(["sim-qemu", "wyse-5070"])).toBe("wyse-5070");
	});

	test("otherwise on the first profile", () => {
		expect(preselectProfile(["nuc-12", "sim-qemu"])).toBe("nuc-12");
	});

	test("keeps a current profile that is still listed", () => {
		expect(preselectProfile(["sim-qemu", "wyse-5070"], "sim-qemu")).toBe(
			"sim-qemu",
		);
		expect(preselectProfile(["sim-qemu", "wyse-5070"], "wyze-5070")).toBe(
			"wyse-5070",
		);
	});

	test("an empty list selects nothing", () => {
		expect(preselectProfile([])).toBe("");
	});
});

describe("profileRefusal", () => {
	const listed = ["sim-qemu", "wyse-5070"];

	test("a listed profile passes", () => {
		expect(profileRefusal("wyse-5070", listed)).toBeNull();
	});

	test("a typo is refused and the message names the profiles there are", () => {
		expect(profileRefusal("wyze-5070", listed)).toBe(
			'Profile "wyze-5070" is not in the fleet repo. Pick one of: sim-qemu, wyse-5070.',
		);
	});
});
