import type {
	CryptoDirectPaymentRequest,
	CryptoDirectPaymentResult,
	CryptoDirectPaymentScope,
} from '@aquarian-metals/coin-moebius-core';
import { bech32 } from '@scure/base';
import { HARDENED_OFFSET, HDKey } from '@scure/bip32';
import { formatAtomic } from './amounts.js';

const profile = { version: 1, asset: 'BTC', network: 'regtest', format: 'p2wpkh' } as const;
const versions = { private: 0x04358394, public: 0x043587cf };
const maxSatoshis = 2_100_000_000_000_000n;
const minEpochMs = 1_000_000_000_000;
const maxEpochMs = 9_999_999_999_999;
const scopeFields = ['storeId', 'mode', 'orderId', 'paymentId'] as const;
const walletFields = ['storeId', 'mode', 'walletVersion'] as const;

export type BitcoinDirectReceiving = typeof profile & { readonly receive: string };

type WalletScope = Pick<CryptoDirectPaymentRequest, (typeof walletFields)[number]>;

export interface BitcoinDirectStore {
	nowMs(): number;
	loadPayment(scope: CryptoDirectPaymentScope): Promise<unknown>;
	loadWallet(scope: WalletScope): Promise<unknown>;
}

function requireValid(condition: boolean): asserts condition {
	if (!condition) throw new Error('INVALID_BITCOIN_DIRECT_RECORD');
}

function fields(input: unknown, names: readonly string[]): Record<string, unknown> {
	requireValid(typeof input === 'object' && input !== null && !Array.isArray(input));
	const prototype: unknown = Object.getPrototypeOf(input);
	requireValid(prototype === Object.prototype || prototype === null);
	requireValid(Reflect.ownKeys(input).length === names.length);
	const values: Record<string, unknown> = {};
	for (const name of names) {
		const field = Object.getOwnPropertyDescriptor(input, name);
		requireValid(field?.enumerable === true && Object.hasOwn(field, 'value'));
		values[name] = field.value;
	}
	return values;
}

function checkProfile(record: Record<string, unknown>) {
	for (const [name, value] of Object.entries(profile)) requireValid(record[name] === value);
}

function validIndex(value: unknown): value is number {
	return (
		typeof value === 'number' &&
		Number.isInteger(value) &&
		value >= 0 &&
		!Object.is(value, -0) &&
		value < HARDENED_OFFSET
	);
}

function addressAt(input: unknown, index: number): string {
	const record = fields(input, [...Object.keys(profile), 'receive']);
	checkProfile(record);
	const { receive } = record;
	requireValid(
		validIndex(index) &&
			typeof receive === 'string' &&
			receive.length === 111 &&
			receive.startsWith('tpub'),
	);
	const branch = HDKey.fromExtendedKey(receive, versions);
	requireValid(
		branch.depth === 4 &&
			branch.index === 0 &&
			branch.privateKey === null &&
			branch.publicExtendedKey === receive,
	);
	const child = branch.deriveChild(index);
	const hash = child.pubKeyHash;
	requireValid(child.index === index && hash?.length === 20);
	return bech32.encode('bcrt', [0, ...bech32.toWords(hash)]);
}

export function deriveBitcoinDirectAddress(
	receiving: BitcoinDirectReceiving,
	index: number,
): string {
	try {
		return addressAt(receiving, index);
	} catch {
		throw new Error('INVALID_BITCOIN_DIRECT_RECEIVING');
	}
}

function paymentScope(input: unknown): CryptoDirectPaymentScope {
	const { storeId, mode, orderId, paymentId } = fields(input, scopeFields);
	requireValid(mode === 'test');
	requireValid(typeof storeId === 'string' && /^proj_[A-Za-z0-9_-]{16}$/.test(storeId));
	requireValid(typeof orderId === 'string' && /^ord_[A-Za-z0-9_-]{16}$/.test(orderId));
	requireValid(typeof paymentId === 'string' && /^cd_btc_[A-Za-z0-9_-]{16}$/.test(paymentId));
	return Object.freeze({ storeId, mode, orderId, paymentId });
}

function epochMilliseconds(value: unknown): value is number {
	return (
		typeof value === 'number' &&
		Number.isSafeInteger(value) &&
		value >= minEpochMs &&
		value <= maxEpochMs
	);
}

function savedPayment(input: unknown, scope: CryptoDirectPaymentScope): CryptoDirectPaymentRequest {
	const record = fields(input, [
		...scopeFields,
		...Object.keys(profile),
		'walletVersion',
		'receiveIndex',
		'address',
		'atomicAmount',
		'expiresAt',
	]);
	for (const name of scopeFields) requireValid(record[name] === scope[name]);
	checkProfile(record);
	const { walletVersion, receiveIndex, address, atomicAmount, expiresAt } = record;
	requireValid(
		typeof walletVersion === 'number' && Number.isSafeInteger(walletVersion) && walletVersion > 0,
	);
	requireValid(validIndex(receiveIndex) && typeof address === 'string' && address.length === 44);
	requireValid(
		typeof atomicAmount === 'string' &&
			/^[1-9][0-9]{0,15}$/.test(atomicAmount) &&
			BigInt(atomicAmount) <= maxSatoshis,
	);
	requireValid(epochMilliseconds(expiresAt));
	return Object.freeze({
		...scope,
		...profile,
		walletVersion,
		receiveIndex,
		address,
		atomicAmount,
		expiresAt,
	});
}

export async function readBitcoinDirectPayment(
	authorized: CryptoDirectPaymentScope,
	store: BitcoinDirectStore,
): Promise<CryptoDirectPaymentResult> {
	try {
		const scope = paymentScope(authorized);
		const startedAt = store.nowMs();
		requireValid(epochMilliseconds(startedAt));
		const payment = savedPayment(await store.loadPayment(scope), scope);
		const {
			storeId,
			mode,
			walletVersion,
			receiveIndex,
			address,
			paymentId,
			atomicAmount,
			expiresAt,
		} = payment;
		const binding = Object.freeze({ storeId, mode, walletVersion });
		const wallet = fields(await store.loadWallet(binding), [...walletFields, 'receiving']);
		for (const name of walletFields) requireValid(wallet[name] === binding[name]);
		requireValid(addressAt(wallet.receiving, receiveIndex) === address);

		const now = store.nowMs();
		requireValid(epochMilliseconds(now) && now >= startedAt);
		if (now >= expiresAt) return Object.freeze({ status: 'expired', payment, checkout: null });

		const amount = formatAtomic(BigInt(atomicAmount));
		const checkout = Object.freeze({
			version: profile.version,
			mode,
			network: profile.network,
			asset: profile.asset,
			paymentId,
			address,
			atomicAmount,
			expiresAt,
			btcAmount: Number(amount),
			uri: `bitcoin:${address}?amount=${amount}`,
		});
		return Object.freeze({ status: 'pending', payment, checkout });
	} catch {
		throw new Error('INVALID_BITCOIN_DIRECT_PAYMENT');
	}
}
