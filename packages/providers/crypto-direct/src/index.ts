import type { PaymentProvider } from '@aquarian-metals/coin-moebius-core';
import { base58xmr, bech32 } from '@scure/base';
import {
	coins,
	ensure,
	ethereumTarget,
	identifier,
	isAsset,
	onEthereum,
	onNetwork,
	onZano,
	payment,
	zanoAssetId,
	type CryptoDirectPayment,
} from './contract.js';

export type { CryptoDirectAsset, CryptoDirectNetwork, CryptoDirectPayment } from './contract.js';

export interface CryptoDirectTransaction {
	chainId: string;
	to: string;
	value: string;
	data: string;
}

export interface CryptoDirectInstructions extends CryptoDirectPayment {
	address: string;
	amountText: string;
	uri: string;
	expiresAt: number;
	reference?: string;
	transaction?: Readonly<CryptoDirectTransaction>;
}

export interface CryptoDirectProviderConfig {
	checkoutEndpoint: string;
	asset?: CryptoDirectPayment['asset'];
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

function bitcoinLink(address: string, amountText: string, network: CryptoDirectPayment['network']) {
	ensure(/^(bc|bcrt)1q[a-z0-9]{38}$/.test(address));
	const decoded = bech32.decode(address as `${string}1${string}`);
	ensure(
		decoded.prefix === (network === 'mainnet' ? 'bc' : 'bcrt') &&
			decoded.words[0] === 0 &&
			bech32.fromWords(decoded.words.slice(1)).length === 20,
	);
	return 'bitcoin:' + address + '?amount=' + amountText;
}

function moneroLink(address: string, amountText: string, network: CryptoDirectPayment['network']) {
	ensure(/^[1-9A-HJ-NP-Za-km-z]{95}$/.test(address));
	const decoded = base58xmr.decode(address);
	ensure(
		decoded.length === 69 &&
			decoded[0] === (network === 'mainnet' ? 42 : 36) &&
			base58xmr.encode(decoded) === address,
	);
	return 'monero:' + address + '?tx_amount=' + amountText;
}

function zanoLink(address: string, amountText: string, terms: CryptoDirectPayment) {
	ensure(/^iZ[1-9A-HJ-NP-Za-km-z]{106}$/.test(address));
	const decoded = base58xmr.decode(address);
	ensure(
		decoded.length === 78 &&
			decoded[0] === 0xf8 &&
			decoded[1] === 0x6c &&
			base58xmr.encode(decoded) === address,
	);
	return (
		'zano:action=send&address=' +
		address +
		'&amount=' +
		amountText +
		'&asset_id=' +
		zanoAssetId(terms.asset, terms.network)
	);
}

function ethereumTransaction(
	terms: CryptoDirectPayment,
	address: string,
	reference: string,
): Readonly<CryptoDirectTransaction> {
	ensure(/^0x[0-9a-fA-F]{40}$/.test(address) && !/^0x0{40}$/.test(address));
	const { chainId, contract } = ethereumTarget(terms.asset, terms.network);
	const amount = BigInt(terms.atomicAmount).toString(16);
	const word = (hex: string) => hex.toLowerCase().padStart(64, '0');
	return Object.freeze(
		contract
			? {
					chainId: '0x' + chainId.toString(16),
					to: contract,
					value: '0x0',
					data: '0xa9059cbb' + word(address.slice(2)) + word(amount) + reference,
				}
			: {
					chainId: '0x' + chainId.toString(16),
					to: address,
					value: '0x' + amount,
					data: '0x' + reference,
				},
	);
}

function instructions(
	value: unknown,
	retryKey: string,
	asset: CryptoDirectPayment['asset'],
	network: CryptoDirectPayment['network'],
): Readonly<CryptoDirectInstructions> {
	const ethereum = onEthereum(asset);
	const { terms, data } = payment(value, [
		'retryKey',
		'address',
		'expiresAt',
		...(ethereum ? ['reference'] : []),
	]);
	const { address, expiresAt } = data;
	ensure(
		terms.asset === asset &&
			terms.network === network &&
			data.retryKey === retryKey &&
			typeof expiresAt === 'number' &&
			Number.isSafeInteger(expiresAt) &&
			expiresAt > Date.now() &&
			typeof address === 'string',
	);
	const { decimals } = coins[asset];
	const padded = terms.atomicAmount.padStart(decimals + 1, '0');
	const amountText = padded.slice(0, -decimals) + '.' + padded.slice(-decimals);
	if (ethereum) {
		const { reference } = data;
		ensure(typeof reference === 'string' && /^[0-9a-f]{32}$/.test(reference));
		const transaction = ethereumTransaction(terms, address, reference);
		return Object.freeze({
			...terms,
			address,
			expiresAt,
			amountText,
			uri: '',
			reference,
			transaction,
		});
	}
	const uri = onZano(asset)
		? zanoLink(address, amountText, terms)
		: (asset === 'XMR' ? moneroLink : bitcoinLink)(address, amountText, network);
	return Object.freeze({ ...terms, address, expiresAt, amountText, uri });
}

export function createCryptoDirectProvider(config: CryptoDirectProviderConfig): PaymentProvider {
	const endpoint = checkoutUrl(config.checkoutEndpoint);
	const retryKey = identifier(config.retryKey);
	const { asset = 'BTC' } = config;
	ensure(isAsset(asset));
	const { network = coins[asset].networks[0] } = config;
	ensure(onNetwork(asset, network));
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
					body: JSON.stringify({ productId, retryKey, asset, network }),
				});
				ensure(response.ok);
				const info = instructions(await response.json(), retryKey, asset, network);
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
