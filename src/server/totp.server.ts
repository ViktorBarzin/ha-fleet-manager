/**
 * TOTP codes (RFC 6238: HMAC-SHA1, 30 s steps, 6 digits), the defaults Home
 * Assistant uses, computed on the server so the secret never needs to reach
 * a phone to show today's code.
 */
import { createHmac } from "node:crypto";

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

function base32(secret: string): Buffer {
	const clean = secret.replace(/[\s=]/g, "").toUpperCase();
	let bits = 0;
	let value = 0;
	const out: number[] = [];
	for (const char of clean) {
		const index = ALPHABET.indexOf(char);
		if (index < 0) throw new Error("the TOTP secret is not base32");
		value = (value << 5) | index;
		bits += 5;
		if (bits >= 8) {
			out.push((value >>> (bits - 8)) & 0xff);
			bits -= 8;
		}
	}
	if (out.length === 0) throw new Error("the TOTP secret is empty");
	return Buffer.from(out);
}

export interface TotpCode {
	code: string;
	/** Seconds until the next code. */
	secondsLeft: number;
}

export function totp(secret: string, nowMs: number): TotpCode {
	const seconds = Math.floor(nowMs / 1000);
	const counter = Buffer.alloc(8);
	counter.writeBigUInt64BE(BigInt(Math.floor(seconds / 30)));
	const mac = createHmac("sha1", base32(secret)).update(counter).digest();
	const offset = (mac[mac.length - 1] ?? 0) & 0x0f;
	const binary = mac.readUInt32BE(offset) & 0x7fffffff;
	return {
		code: String(binary % 1_000_000).padStart(6, "0"),
		secondsLeft: 30 - (seconds % 30),
	};
}
