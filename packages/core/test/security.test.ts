import { describe, expect, it } from 'vitest';
import {
	assertSafeRedirectUrl,
	bytesToBase64,
	bytesToHex,
	headerValue,
	hmacSign,
	timingSafeStringEqual,
} from '../src/index.js';

describe('timingSafeStringEqual', () => {
	it.each([
		['abc', 'abc', true],
		['abc', 'abd', false],
		['abc', 'abcd', false],
		['', '', true],
	])('%s vs %s is %s', (a, b, expected) => {
		expect(timingSafeStringEqual(a, b)).toBe(expected);
	});
});

describe('headerValue', () => {
	it('finds a header whatever its case', () => {
		expect(headerValue({ 'X-Sig': 'v' }, 'x-sig')).toBe('v');
		expect(headerValue({ 'x-sig': 'v' }, 'X-SIG')).toBe('v');
	});

	it('returns undefined when the header is absent', () => {
		expect(headerValue({ other: 'v' }, 'x-sig')).toBeUndefined();
	});
});

describe('byte encoders', () => {
	const bytes = new Uint8Array([0, 15, 16, 255, 251]);

	it('writes lowercase hex with two digits a byte', () => {
		expect(bytesToHex(bytes)).toBe('000f10fffb');
	});

	it('writes standard base64 with padding', () => {
		expect(bytesToBase64(bytes)).toBe('AA8Q//s=');
	});
});

describe('hmacSign', () => {
	const key = 'Jefe';
	const message = 'what do ya want for nothing?';

	it('matches the published SHA-256 test vector', async () => {
		expect(bytesToHex(await hmacSign('SHA-256', key, message))).toBe(
			'5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843',
		);
	});

	it('matches the published SHA-512 test vector', async () => {
		expect(bytesToHex(await hmacSign('SHA-512', key, message))).toBe(
			'164b7a7bfcf819e2e395fbe73b56e0a387bd64222e831fd610270cd7ea250554' +
				'9758bf75c05a994a6d034f65f8f0e6fdcaeab1a34d4a6b4b636e070a38bce737',
		);
	});

	it('gives the same result for a key or message passed as bytes', async () => {
		const encoder = new TextEncoder();
		expect(await hmacSign('SHA-256', encoder.encode(key), encoder.encode(message))).toEqual(
			await hmacSign('SHA-256', key, message),
		);
	});
});

describe('assertSafeRedirectUrl', () => {
	it.each([
		'https://pay.example.com/checkout',
		'http://localhost:4200/return',
		'http://127.0.0.1/return',
		'http://[::1]/return',
	])('allows %s', (url) => {
		expect(() => assertSafeRedirectUrl(url, 'paypal')).not.toThrow();
	});

	it.each(['http://pay.example.com/checkout', 'javascript:alert(1)', 'data:text/html,hi'])(
		'refuses %s and names the provider',
		(url) => {
			expect(() => assertSafeRedirectUrl(url, 'paypal')).toThrow(
				/^coin-moebius\/paypal: redirect URL scheme ".+" is not allowed$/,
			);
		},
	);
});
