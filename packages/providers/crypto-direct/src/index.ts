import type { PaymentProvider } from '@aquarian-metals/coin-moebius-core';
import { bech32 } from '@scure/base';
import { ensure, identifier, payment, type CryptoDirectPayment } from './contract.js';

export type { CryptoDirectPayment } from './contract.js';

export interface CryptoDirectInstructions extends CryptoDirectPayment {
	address: string;
	amountText: string;
	uri: string;
	expiresAt: number;
}

export interface CryptoDirectProviderConfig {
	checkoutEndpoint: string;
	network?: CryptoDirectPayment['network'];
	retryKey: string;
	onInstructions: (instructions: Readonly<CryptoDirectInstructions>) => void;
	fetcher?: typeof fetch;
}

function checkoutUrl(endpoint: string) {
	ensure(typeof endpoint === 'string' && !/[\s\\#]/.test(endpoint));
	const relative = /^\/(?!\/)/.test(endpoint);
	if (relative && !globalThis.location) return endpoint;
	ensure(relative || /^https?:\/\/[^/]/i.test(endpoint));
	const url = new URL(endpoint, globalThis.location?.origin);
	const local = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
	ensure(
		!url.username &&
			!url.password &&
			(url.protocol === 'https:' || (local && url.protocol === 'http:')),
	);
	return url.href;
}

function instructions(
	value: unknown,
	retryKey: string,
	network: CryptoDirectPayment['network'],
): Readonly<CryptoDirectInstructions> {
	const { terms, data } = payment(value, ['retryKey', 'address', 'expiresAt']);
	const { address, expiresAt } = data;
	ensure(
		terms.network === network &&
			data.retryKey === retryKey &&
			typeof expiresAt === 'number' &&
			Number.isSafeInteger(expiresAt) &&
			expiresAt > Date.now(),
	);
	const prefix = network === 'mainnet' ? 'bc' : 'bcrt';
	ensure(typeof address === 'string' && /^(bc|bcrt)1q[a-z0-9]{38}$/.test(address));
	const decoded = bech32.decode(address);
	ensure(
		decoded.prefix === prefix &&
			decoded.words[0] === 0 &&
			bech32.fromWords(decoded.words.slice(1)).length === 20,
	);
	const padded = terms.atomicAmount.padStart(9, '0');
	const amountText = padded.slice(0, -8) + '.' + padded.slice(-8);
	const uri = 'bitcoin:' + address + '?amount=' + amountText;
	return Object.freeze({ ...terms, address, expiresAt, amountText, uri });
}

export function createCryptoDirectProvider(config: CryptoDirectProviderConfig): PaymentProvider {
	const endpoint = checkoutUrl(config.checkoutEndpoint);
	const retryKey = identifier(config.retryKey);
	const { network = 'regtest' } = config;
	ensure(network === 'regtest' || network === 'mainnet');
	if (network === 'mainnet') ensure(endpoint.startsWith('https://'));
	const { onInstructions, fetcher = globalThis.fetch.bind(globalThis) } = config;
	ensure(typeof onInstructions === 'function');
	return {
		id: 'crypto-direct',
		name: 'Crypto Direct',
		async initiate(options, callbacks) {
			try {
				const { amount, currency } = options;
				const productId = identifier(options.productId);
				const response = await fetcher(endpoint, {
					method: 'POST',
					redirect: 'error',
					cache: 'no-store',
					signal: AbortSignal.timeout(30000),
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify({ productId, retryKey, asset: 'BTC', network }),
				});
				ensure(response.ok);
				const info = instructions(await response.json(), retryKey, network);
				ensure(
					info.productId === productId && info.amount === amount && info.currency === currency,
				);
				onInstructions(info);
				callbacks.onPending?.({
					status: 'pending',
					provider: 'crypto-direct',
					paymentId: info.paymentId,
					amount,
					currency,
					metadata: {
						productId,
						asset: info.asset,
						network: info.network,
						atomicAmount: info.atomicAmount,
						expiresAt: info.expiresAt,
					},
					timestamp: Date.now(),
				});
			} catch {
				callbacks.onError(new Error('Crypto Direct checkout unavailable'));
			}
		},
	};
}
