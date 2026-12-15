import { ensure, identifier, record } from './contract.js';

export interface BTCPayConnection {
	serverUrl: string;
	storeId: string;
	connectionId: string;
	generation: string;
	mode: 'test' | 'live';
	apiKey: string;
	fetcher?: typeof fetch;
}

const maxBody = 1024 * 1024;
const timeout = 15000;

export class InvoiceRefused extends Error {
	constructor() {
		super('coin-moebius/btcpayserver: CREATE_REFUSED');
	}
}

function originFor(config: BTCPayConnection) {
	let url: URL;
	try {
		url = new URL(config.serverUrl);
	} catch {
		throw new Error('coin-moebius/btcpayserver: INVALID_ORIGIN');
	}
	const host = url.hostname;
	const localTest = config.mode === 'test' && host === '127.0.0.1' && url.protocol === 'http:';
	const publicName =
		/^([a-z0-9][a-z0-9-]{0,62}\.)+[a-z]{2,63}$/.test(host) &&
		!/\.(?:localhost|local|internal|home|lan)$/.test(host);
	ensure(localTest || (url.protocol === 'https:' && publicName && !url.port), 'INVALID_ORIGIN');
	ensure(
		config.serverUrl === url.origin || config.serverUrl === url.origin + '/',
		'INVALID_ORIGIN',
	);
	return url.origin;
}

async function readJson(response: Response, expectedStatus?: number): Promise<unknown> {
	ensure(
		(expectedStatus === undefined ? response.ok : response.status === expectedStatus) &&
			!response.redirected,
		'UPSTREAM_REFUSED',
	);
	if (!response.body) return undefined;
	const reader = response.body.getReader();
	const decoder = new TextDecoder('utf-8', { fatal: true });
	let size = 0;
	let body = '';
	try {
		for (;;) {
			const { done, value } = await reader.read();
			if (done) break;
			size += value.byteLength;
			ensure(size <= maxBody, 'RESPONSE_TOO_LARGE');
			body += decoder.decode(value, { stream: true });
		}
	} finally {
		reader.releaseLock();
	}
	body += decoder.decode();
	if (!body) return undefined;
	ensure(
		/^application\/json(?:;|$)/i.test(response.headers.get('content-type') ?? ''),
		'INVALID_CONTENT_TYPE',
	);
	return JSON.parse(body) as unknown;
}

export function transport(config: BTCPayConnection) {
	const origin = originFor(config);
	const apiKey = config.apiKey;
	ensure(typeof apiKey === 'string' && /^[!-~]{1,512}$/.test(apiKey), 'INVALID_API_KEY');
	ensure(config.mode === 'test' || config.mode === 'live', 'INVALID_MODE');
	const scope = JSON.stringify([
		origin,
		identifier(config.storeId),
		identifier(config.connectionId),
		identifier(config.generation),
		config.mode,
	]);
	const fetcher = config.fetcher ?? globalThis.fetch;
	async function request(
		path: string,
		body?: unknown,
		method = body === undefined ? 'GET' : 'POST',
		requireSessionDenial = false,
	): Promise<unknown> {
		const url = new URL(path, origin);
		ensure(url.origin === origin && url.pathname.startsWith('/') && !url.hash, 'INVALID_PATH');
		const controller = new AbortController();
		const timer = setTimeout(() => controller.abort(), timeout);
		try {
			const response = await fetcher(url.href, {
				method,
				headers: {
					Authorization: 'token ' + apiKey,
					'Content-Type': 'application/json',
					Accept: 'application/json',
				},
				body: JSON.stringify(body),
				redirect: 'error',
				cache: 'no-store',
				credentials: 'omit',
				signal: controller.signal,
			});
			ensure(!response.url || response.url === url.href, 'WRONG_ORIGIN');
			if (requireSessionDenial) {
				ensure(response.status === 403 && !response.redirected, 'SESSION_REQUIRED');
				const refusal = record(await readJson(response, 403));
				ensure(refusal.detail === 'User session required', 'SESSION_REQUIRED');
				return;
			}
			if (body !== undefined && response.status >= 400 && response.status < 500)
				throw new InvoiceRefused();
			return await readJson(response);
		} catch (error) {
			controller.abort();
			if (error instanceof InvoiceRefused) throw error;
			throw new Error('coin-moebius/btcpayserver: UPSTREAM_REQUEST_FAILED');
		} finally {
			clearTimeout(timer);
		}
	}
	return { origin, scope, request };
}

export function list(value: unknown, limit = 100) {
	ensure(Array.isArray(value) && value.length <= limit, 'INVALID_LIST');
	return value.map(record);
}
