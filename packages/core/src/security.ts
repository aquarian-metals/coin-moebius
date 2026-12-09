export function timingSafeStringEqual(a: string, b: string): boolean {
	if (a.length !== b.length) return false;
	let mismatch = 0;
	for (let i = 0; i < a.length; i++) {
		mismatch |= a.charCodeAt(i) ^ b.charCodeAt(i);
	}
	return mismatch === 0;
}

export function headerValue(
	headers: Record<string, string | undefined>,
	name: string,
): string | undefined {
	const lower = name.toLowerCase();
	for (const [key, value] of Object.entries(headers)) {
		if (key.toLowerCase() === lower) return value;
	}
	return undefined;
}

export function bytesToHex(bytes: Uint8Array): string {
	let out = '';
	for (const b of bytes) out += b.toString(16).padStart(2, '0');
	return out;
}

export function bytesToBase64(bytes: Uint8Array): string {
	let binary = '';
	for (const b of bytes) binary += String.fromCharCode(b);
	return btoa(binary);
}

function asBytes(value: string | Uint8Array): BufferSource {
	return typeof value === 'string' ? new TextEncoder().encode(value) : value;
}

export async function hmacSign(
	hash: 'SHA-256' | 'SHA-512',
	secret: string | Uint8Array,
	message: string | Uint8Array,
): Promise<Uint8Array> {
	const key = await crypto.subtle.importKey('raw', asBytes(secret), { name: 'HMAC', hash }, false, [
		'sign',
	]);
	return new Uint8Array(await crypto.subtle.sign('HMAC', key, asBytes(message)));
}

export function assertSafeRedirectUrl(url: string, provider: string): void {
	const parsed = new URL(url);
	const local =
		parsed.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname);
	if (parsed.protocol !== 'https:' && !local) {
		throw new Error(
			`coin-moebius/${provider}: redirect URL scheme "${parsed.protocol}" is not allowed`,
		);
	}
}
