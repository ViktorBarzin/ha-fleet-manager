import { expect, test } from "bun:test";

import { installerRejection } from "./installer.server";

const URL = "http://app/api/installer/sites";
const request = (authorization?: string) =>
	new Request(URL, { headers: authorization ? { authorization } : {} });

test("with no token configured the route does not exist", () => {
	expect(installerRejection(request("Bearer anything"), null)?.status).toBe(
		404,
	);
});

test("the configured token passes; anything else is 401", () => {
	expect(installerRejection(request("Bearer s3cret"), "s3cret")).toBeNull();
	for (const header of [
		undefined,
		"Bearer ",
		"Bearer s3cre",
		"s3cret",
		"Basic s3cret",
	])
		expect(installerRejection(request(header), "s3cret")?.status).toBe(401);
});
