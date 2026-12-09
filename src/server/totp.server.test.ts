import { expect, test } from "bun:test";

import { totp } from "./totp.server";

// RFC 6238 appendix B, SHA-1: the 20-byte ASCII secret "12345678901234567890".
const SECRET = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";

test.each([
	[59, "287082"],
	[1111111109, "081804"],
	[1234567890, "005924"],
	[2000000000, "279037"],
])("at %d s the code is %s", (seconds, code) => {
	expect(totp(SECRET, seconds * 1000)).toEqual({
		code,
		secondsLeft: 30 - (seconds % 30),
	});
});

test("takes lower case, spaces and padding, as authenticator apps show them", () => {
	expect(totp("gezd gnbv gy3t qojq gezd gnbv gy3t qojq==", 59_000).code).toBe(
		"287082",
	);
});

test("refuses a secret that is not base32", () => {
	expect(() => totp("not base32!", 0)).toThrow();
});
