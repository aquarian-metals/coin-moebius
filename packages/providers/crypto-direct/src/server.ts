import {
	bytesToHex,
	hmacSign,
	timingSafeStringEqual,
	type WebhookEvent,
} from '@aquarian-metals/coin-moebius-core';
import { ensure, isNetwork, payment, type CryptoDirectPayment } from './contract.js';

export {
	ethereumTarget as cryptoDirectEthereumTarget,
	zanoAssetId as cryptoDirectZanoAssetId,
} from './contract.js';

export interface CryptoDirectNotification extends CryptoDirectPayment {
	provider: 'crypto-direct';
	status: 'success';
	timestamp: number;
	confirmations: number;
	txId: string;
}

export interface CryptoDirectVerifierConfig {
	network?: CryptoDirectPayment['network'];
	hmacSecret: string;
}

function credential(secret: string) {
	if (typeof secret !== 'string' || secret.trim().length < 32)
		throw new Error('Crypto Direct requires a dedicated hmacSecret of at least 32 characters');
}

function event(value: unknown): WebhookEvent {
	const { data, terms } = payment(value, [
		'provider',
		'status',
		'timestamp',
		'confirmations',
		'txId',
	]);
	const { provider, status, timestamp, confirmations, txId } = data;
	ensure(provider === 'crypto-direct' && status === 'success');
	ensure(
		typeof timestamp === 'number' &&
			Number.isSafeInteger(timestamp) &&
			Math.abs(Date.now() - timestamp) <= 300000,
	);
	ensure(
		typeof confirmations === 'number' && Number.isSafeInteger(confirmations) && confirmations > 0,
	);
	ensure(typeof txId === 'string' && /^[0-9a-f]{64}$/.test(txId) && !/^0+$/.test(txId));
	const { paymentId, amount, currency, ...metadata } = terms;
	return {
		kind: 'payment',
		provider,
		status,
		timestamp,
		paymentId,
		amount,
		currency,
		metadata: { ...metadata, txId, confirmations },
	};
}

function signature(headers: unknown) {
	if (headers instanceof Headers) return headers.get('x-crypto-direct-sig');
	ensure(headers && typeof headers === 'object');
	const entries = Object.entries(headers as Record<string, unknown>).filter(
		([key]) => key.toLowerCase() === 'x-crypto-direct-sig',
	);
	ensure(entries.length === 1);
	return entries[0][1];
}

async function sign(body: string, secret: string) {
	return bytesToHex(await hmacSign('SHA-256', secret, body));
}

export async function signCryptoDirectNotification(
	notification: CryptoDirectNotification,
	hmacSecret: string,
) {
	credential(hmacSecret);
	const body = JSON.stringify(notification);
	event(JSON.parse(body));
	return { body, headers: { 'x-crypto-direct-sig': await sign(body, hmacSecret) } };
}

export function createCryptoDirectVerifier({
	hmacSecret,
	network = 'regtest',
}: CryptoDirectVerifierConfig) {
	ensure(isNetwork(network));
	credential(hmacSecret);
	return async (rawBody: unknown, headers?: unknown): Promise<WebhookEvent> => {
		try {
			ensure(typeof rawBody === 'string' && rawBody.length <= 4096);
			const supplied = signature(headers);
			ensure(typeof supplied === 'string' && /^[0-9a-f]{64}$/.test(supplied));
			ensure(timingSafeStringEqual(await sign(rawBody, hmacSecret), supplied));
			const result = event(JSON.parse(rawBody));
			ensure(result.kind === 'payment' && result.metadata.network === network);
			return result;
		} catch {
			throw new Error('Invalid Crypto Direct notification');
		}
	};
}
