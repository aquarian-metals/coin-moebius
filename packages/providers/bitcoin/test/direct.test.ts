import { HDKey } from '@scure/bip32';
import { describe, expect, it, vi } from 'vitest';
import type { CryptoDirectPaymentRequest } from '@aquarian-metals/coin-moebius-core';
import {
	deriveBitcoinDirectAddress,
	readBitcoinDirectPayment,
	type BitcoinDirectReceiving,
} from '../src/direct.js';
import { createBitcoinProvider } from '../src/index.js';

const now = 1_800_000_000_000;
const address = 'bcrt1q0qj6cn9l7yhrul0ycfp8xt77fuw2v0mew6wzcs';
const otherAddress = 'bcrt1qehxn03razqdjwdmunelsks3x3ugnw054pmxxyq';

function publicFixture(depth = 4, index = 0, fill = 42) {
	return new HDKey({
		versions: { private: 0x04358394, public: 0x043587cf },
		publicKey: Buffer.from(
			'0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798',
			'hex',
		),
		chainCode: new Uint8Array(32).fill(fill),
		depth,
		index,
	}).publicExtendedKey;
}

const receiving: BitcoinDirectReceiving = {
	version: 1,
	asset: 'BTC',
	network: 'regtest',
	format: 'p2wpkh',
	receive: publicFixture(),
};
const scope = {
	storeId: 'proj_A0123456789bcdef',
	mode: 'test',
	orderId: 'ord_A0123456789bcdef',
	paymentId: 'cd_btc_A0123456789bcdef',
} as const;
const wallet = { storeId: scope.storeId, mode: scope.mode, walletVersion: 3, receiving };
const payment: CryptoDirectPaymentRequest = {
	...scope,
	version: 1,
	network: 'regtest',
	asset: 'BTC',
	format: 'p2wpkh',
	walletVersion: 3,
	atomicAmount: '50000',
	expiresAt: now + 1000,
	receiveIndex: 0,
	address,
};

function storage(saved: unknown = payment, historical: unknown = wallet) {
	return {
		nowMs: vi.fn(() => now),
		loadPayment: vi.fn(async () => saved),
		loadWallet: vi.fn(async () => historical),
	};
}

describe('Crypto Direct Bitcoin test payments', () => {
	it('reads only the original wallet version and repeats the same buyer instructions', async () => {
		const store = storage();
		const result = await readBitcoinDirectPayment(scope, store);
		expect(store.loadPayment).toHaveBeenCalledWith(scope);
		expect(store.loadWallet).toHaveBeenCalledWith({
			storeId: scope.storeId,
			mode: 'test',
			walletVersion: 3,
		});
		expect(await readBitcoinDirectPayment(scope, store)).toEqual(result);
		expect(result.payment).toEqual(payment);
		expect(result.status).toBe('pending');
		expect(result.checkout).toStrictEqual({
			version: 1,
			mode: 'test',
			asset: 'BTC',
			network: 'regtest',
			paymentId: scope.paymentId,
			address,
			atomicAmount: '50000',
			btcAmount: 0.0005,
			uri: 'bitcoin:' + address + '?amount=0.0005',
			expiresAt: payment.expiresAt,
		});
		expect(JSON.stringify(result)).not.toContain(receiving.receive);
		for (const value of [result, result.checkout, result.payment])
			expect(Object.isFrozen(value)).toBe(true);
	});

	it('passes only the projection to the existing Bitcoin renderer and never signals a sale', async () => {
		const { checkout } = await readBitcoinDirectPayment(scope, storage());
		const pending = vi.fn(),
			success = vi.fn(),
			error = vi.fn();
		const render = vi.fn(() => () => undefined);
		const provider = createBitcoinProvider({
			fetcher: async () => Response.json(checkout),
			renderModal: render,
		});
		await provider.initiate(
			{ productId: 'book', amount: 1, currency: 'USD' },
			{
				onPending: pending,
				onSuccess: success,
				onError: error,
			},
		);
		expect(render).toHaveBeenCalledWith(checkout, expect.any(Object));
		expect(pending).toHaveBeenCalledOnce();
		expect(success).not.toHaveBeenCalled();
		expect(error).not.toHaveBeenCalled();
	});

	it('keeps the address for matching without offering an expired checkout', async () => {
		const store = storage();
		store.nowMs.mockReturnValue(payment.expiresAt - 1);
		const active = await readBitcoinDirectPayment(scope, store);
		expect(active.checkout?.address).toBe(address);
		for (const at of [payment.expiresAt, payment.expiresAt + 1]) {
			store.nowMs.mockReturnValue(at);
			expect(await readBitcoinDirectPayment(scope, store)).toEqual({
				status: 'expired',
				payment,
				checkout: null,
			});
		}
	});

	it('checks expiry again after the wallet lookup', async () => {
		const store = storage();
		store.loadWallet.mockImplementationOnce(async () => {
			store.nowMs.mockReturnValue(payment.expiresAt);
			return wallet;
		});
		expect((await readBitcoinDirectPayment(scope, store)).checkout).toBeNull();
	});

	it('uses a snapshot of the payment even when storage changes during the wallet lookup', async () => {
		const record = { ...payment };
		const store = storage(record);
		store.loadWallet.mockImplementationOnce(async () => {
			record.address = otherAddress;
			record.atomicAmount = '1';
			return wallet;
		});
		const result = await readBitcoinDirectPayment(scope, store);
		expect(result.payment).toEqual(payment);
		expect(result.checkout?.uri).toBe('bitcoin:' + address + '?amount=0.0005');
	});

	it.each([
		[0, address],
		[1, otherAddress],
		[20, 'bcrt1q0f4u4sjed85aj3csz5z5syhxff0vmmjv5dew3d'],
		[1021, 'bcrt1q4se4k3s3vgd5kxq3m2p5up9qvucte5qql27d9h'],
		[2147483647, 'bcrt1q3lctqjptgk874u7cs5x784rp7hwrx7fu62cm3y'],
	] as const)('uses exactly receive index %i', (index, expected) => {
		expect(deriveBitcoinDirectAddress(receiving, index)).toBe(expected);
	});

	it('round-trips the exact satoshi amount through a decimal link without rounding', async () => {
		const max = 2_100_000_000_000_000n;
		let value = 1n;
		for (const amount of [
			1n,
			10n,
			100000000n,
			max - 1n,
			max,
			...Array.from({ length: 40 }, () => {
				value = (value * 48271n) % max;
				return value + 1n;
			}),
		]) {
			const atomicAmount = String(amount);
			const { checkout } = await readBitcoinDirectPayment(
				scope,
				storage({ ...payment, atomicAmount }),
			);
			const uri = new URL(checkout?.uri ?? '');
			const decimal = uri.searchParams.get('amount') ?? '';
			expect(decimal).toMatch(/^(0|[1-9]\d*)(\.\d{0,7}[1-9])?$/);
			const [whole, fraction = ''] = decimal.split('.');
			expect(BigInt(whole + fraction.padEnd(8, '0'))).toBe(amount);
			expect(checkout?.atomicAmount).toBe(atomicAmount);
		}
	});
});

describe('Crypto Direct refuses untrusted input', () => {
	const secret = 'tprv' + 'A'.repeat(107);
	const denied = 'INVALID_BITCOIN_DIRECT_PAYMENT';
	const badKey = 'INVALID_BITCOIN_DIRECT_RECEIVING';
	const malformed = [
		{ version: 2 },
		{ version: '1' },
		{ asset: 'BCH' },
		{ network: 'mainnet' },
		{ network: 'testnet' },
		{ format: 'p2tr' },
		{ tokenId: 'BTC' },
		{ words: secret },
		{ receive: secret },
		{ receive: publicFixture(3) },
		{ receive: publicFixture(4, 1) },
		{ receive: 'tpub' + 'X'.repeat(107) },
		{ receive: address },
		{ receive: 'word '.repeat(12) },
		{ receive: receiving.receive + '\n' },
	];

	it('rejects private, malformed, unapproved and wrong-network receiving data without an echo', () => {
		for (const patch of malformed) {
			const invalid = { ...receiving, ...patch } as BitcoinDirectReceiving;
			expect(() => deriveBitcoinDirectAddress(invalid, 0)).toThrow(new Error(badKey));
		}
		for (const index of [-1, -0, 0.2, 2147483648, NaN, Infinity]) {
			expect(() => deriveBitcoinDirectAddress(receiving, index)).toThrow(new Error(badKey));
		}
	});

	it('does not load a payment for a malformed identity or a caller-supplied destination', async () => {
		const store = storage();
		for (const patch of [
			{ mode: 'live' },
			{ orderId: secret },
			{ storeId: '' },
			{ paymentId: 'abc' },
			{ paymentId: 'btc_abcdef0123456789' },
			{ address },
			{ walletVersion: 2 },
		]) {
			const input = { ...scope, ...patch } as typeof scope;
			await expect(readBitcoinDirectPayment(input, store)).rejects.toThrow(new Error(denied));
		}
		expect(store.loadPayment).not.toHaveBeenCalled();
	});

	it('fails before loading a key on cross-store, cross-order, cross-payment or live records', async () => {
		for (const patch of [
			{ storeId: 'proj_B0123456789bcdef' },
			{ orderId: 'ord_B0123456789bcdef' },
			{ paymentId: 'cd_btc_B0123456789bcdef' },
			{ mode: 'live' },
		]) {
			const store = storage({ ...payment, ...patch });
			await expect(readBitcoinDirectPayment(scope, store)).rejects.toThrow(new Error(denied));
			expect(store.loadWallet).not.toHaveBeenCalled();
		}
	});

	it('refuses unsupported payment formats, supplied fields and malformed values', async () => {
		const invalid = [
			{ version: 2 },
			{ expiresAt: 1_800_000_000 },
			{ expiresAt: 1_800_000_000_000_000 },
			{ network: 'testnet' },
			{ network: 'mainnet' },
			{ asset: 'BCH' },
			{ asset: 'XMR' },
			{ asset: 'ZANO' },
			{ asset: 'ETH' },
			{ asset: 'USDC', tokenId: 'usdc' },
			{ tokenId: 'BTC' },
			{ format: 'p2sh' },
			{ uri: 'bitcoin:' + otherAddress },
			{ metadata: { secret } },
			{ receive: receiving.receive },
			{ raw: secret },
			{ address: otherAddress },
			{ address: secret },
			{ address: address.toUpperCase() },
			{ [Symbol('hidden')]: secret },
			{ status: 'success' },
			{ paymentId: secret },
			...[
				0,
				'0',
				'01',
				'1.0',
				'1e3',
				'1\n',
				' 5',
				'+1',
				'-1',
				1,
				1n,
				'2100000000000001',
				'9'.repeat(1000),
				secret,
			].map((atomicAmount) => ({ atomicAmount })),
			...[-1, -0, 1, 0.5, 2147483648, NaN, '0', null].map((receiveIndex) => ({ receiveIndex })),
			...[null, '1', 0, -1, 1.5, Infinity, 2 ** 53].flatMap((value) => [
				{ expiresAt: value },
				{ walletVersion: value },
			]),
		];
		for (const patch of invalid) {
			await expect(
				readBitcoinDirectPayment(scope, storage({ ...payment, ...patch })),
			).rejects.toThrow(new Error(denied));
		}
	});

	it('rejects a missing record, swapped branch or the wrong historical wallet', async () => {
		for (const patch of [
			{ mode: 'live' },
			{ walletVersion: 4 },
			{ storeId: 'proj_B0123456789bcdef' },
			{ receiving: { ...receiving, receive: publicFixture(4, 0, 43) } },
			{ receiving: { ...receiving, network: 'testnet' } },
			{ privateKey: secret },
		]) {
			await expect(
				readBitcoinDirectPayment(scope, storage(payment, { ...wallet, ...patch })),
			).rejects.toThrow(new Error(denied));
		}
		const get = vi.fn(() => secret);
		for (const saved of [
			null,
			[],
			{},
			Object.create(payment),
			Object.defineProperty({ ...payment }, 'address', { get }),
			Object.defineProperty({ ...payment }, 'words', { value: secret }),
			new Proxy(payment, {
				ownKeys() {
					throw new Error(secret);
				},
			}),
		]) {
			await expect(readBitcoinDirectPayment(scope, storage(saved))).rejects.toThrow(
				new Error(denied),
			);
		}
		expect(get).not.toHaveBeenCalled();
		await expect(readBitcoinDirectPayment(scope, storage(payment, null))).rejects.toThrow(
			new Error(denied),
		);
	});

	it('fails closed if the server clock is missing, in seconds, unsafe or moves backwards', async () => {
		const broken = storage();
		broken.nowMs.mockReturnValue(NaN);
		await expect(readBitcoinDirectPayment(scope, broken)).rejects.toThrow(new Error(denied));
		expect(broken.loadPayment).not.toHaveBeenCalled();
		for (const time of [NaN, 0, -1, 1_800_000_000, 2 ** 53, Infinity, now - 1]) {
			const store = storage();
			store.nowMs.mockReturnValueOnce(now).mockReturnValue(time);
			await expect(readBitcoinDirectPayment(scope, store)).rejects.toThrow(new Error(denied));
		}
	});

	it.each(['loadPayment', 'loadWallet'] as const)(
		'never exposes an exception from %s',
		async (lookup) => {
			const store = storage();
			store[lookup].mockRejectedValue(new Error(secret));
			const failure: unknown = await readBitcoinDirectPayment(scope, store).catch(
				(err: unknown) => err,
			);
			expect(failure).toEqual(new Error(denied));
			expect(JSON.stringify(failure)).not.toContain(secret);
			expect(failure).not.toHaveProperty('cause');
		},
	);
});
