import { describe, it, expect, vi } from 'vitest';
import { bech32 } from '@scure/base';
import { createHmac } from 'node:crypto';
import { createPaymentManager } from '@aquarian-metals/coin-moebius-core';
import { createVerifierRegistry } from '@aquarian-metals/coin-moebius-server';
import { createCryptoDirectProvider } from '../src/index.js';
import { createCryptoDirectVerifier, signCryptoDirectNotification } from '../src/server.js';

const invoice = { productId: 'shirt', currency: 'USD', amount: 25 };
const terms = {
	...invoice,
	paymentId: 'test-1',
	asset: 'BTC',
	network: 'regtest',
	atomicAmount: '50000',
} as const;
const address = 'bcrt1q2cec2gekurckshaypcpwklk35ft5s0f9ly0u50';
const instructions = { ...terms, retryKey: 'attempt-1', address, expiresAt: Date.now() + 600000 };
const secret = 'test-only-credential-for-a-local-service';
const paid = {
	...terms,
	provider: 'crypto-direct',
	status: 'success',
	timestamp: Date.now(),
	confirmations: 2,
	txId: 'a'.repeat(64),
} as const;
const config = { checkoutEndpoint: '/checkout', retryKey: 'attempt-1', onInstructions: vi.fn() };

function checkout(reply: unknown) {
	const fetcher = vi.fn(async () => Response.json(reply));
	const provider = createCryptoDirectProvider({ ...config, fetcher });
	const manager = createPaymentManager({ providers: [provider] });
	const pending = vi.fn(),
		success = vi.fn(),
		error = vi.fn();
	manager.onPending(pending);
	manager.onSuccess(success);
	manager.onError(error);
	return { manager, pending, success, error, fetcher };
}

describe('Crypto Direct checkout', () => {
	it('presents an exact payment from an independent checkout and reports pending only', async () => {
		const { manager, pending, success, error, fetcher } = checkout(instructions);
		await manager.initiate({ ...invoice, metadata: { secret: 'never forward' } });
		expect(fetcher).toHaveBeenCalledWith(
			'/checkout',
			expect.objectContaining({
				method: 'POST',
				redirect: 'error',
				body: JSON.stringify({
					productId: 'shirt',
					retryKey: 'attempt-1',
					asset: 'BTC',
					network: 'regtest',
				}),
			}),
		);
		expect(config.onInstructions).toHaveBeenCalledWith(
			expect.objectContaining({
				address,
				amountText: '0.00050000',
				uri: 'bitcoin:' + address + '?amount=0.00050000',
			}),
		);
		expect(pending).toHaveBeenCalledWith(
			expect.objectContaining({
				paymentId: 'test-1',
				status: 'pending',
				provider: 'crypto-direct',
				amount: 25,
				currency: 'USD',
			}),
		);
		expect(success).not.toHaveBeenCalled();
		expect(error).not.toHaveBeenCalled();
	});
	it.each([
		{ asset: 'ETH' },
		{ network: 'mainnet' },
		{ address: 'bc1' },
		{ address: address.slice(0, -1) + 'v' },
		{ atomicAmount: '0' },
		{ atomicAmount: '0.1' },
		{ atomicAmount: '2100000000000001' },
		{ atomicAmount: '01' },
		{ uri: 'javascript:void(0)' },
		{ key: 'extra' },
		{ expiresAt: 1 },
		{ expiresAt: 1.2 },
		{ currency: 'EUR' },
		{ amount: 12 },
		{ productId: 'other' },
		{ retryKey: 'other' },
		{ paymentId: '' },
		{ status: 'success' },
	])('rejects incompatible or changed instructions %j', async (change) => {
		const { manager, error, success, pending } = checkout({ ...instructions, ...change });
		await manager.initiate(invoice);
		expect(error).toHaveBeenCalledOnce();
		expect(config.onInstructions).not.toHaveBeenCalled();
		expect(pending).not.toHaveBeenCalled();
		expect(success).not.toHaveBeenCalled();
	});
	it.each([
		'http://example.org',
		'//example.org',
		'/\\example.org',
		'https://user@example.org',
		'javascript:alert(1)',
	])('refuses %s', (checkoutEndpoint) => {
		expect(() => createCryptoDirectProvider({ ...config, checkoutEndpoint })).toThrow();
	});
	it('does not expose service errors', async () => {
		const provider = createCryptoDirectProvider({
			...config,
			fetcher: async () => {
				throw new Error('sensitive detail');
			},
		});
		const onError = vi.fn();
		await provider.initiate(invoice, { onSuccess: vi.fn(), onError });
		expect(onError).toHaveBeenCalledWith(new Error('Crypto Direct checkout unavailable'));
	});
});

describe('Crypto Direct signed notifications', () => {
	const registry = createVerifierRegistry();
	registry.register('crypto-direct', createCryptoDirectVerifier({ hmacSecret: secret }));
	const signature = (body: string) => ({
		'X-Crypto-Direct-Sig': createHmac('sha256', secret).update(body).digest('hex'),
	});
	const verify = (body: string, headers = signature(body)) =>
		registry.verify(body, headers, 'crypto-direct');
	it('verifies the original bytes and returns a stable payment ID on retries', async () => {
		const { body, headers } = await signCryptoDirectNotification(paid, secret);
		expect(headers['x-crypto-direct-sig']).toBe(signature(body)['X-Crypto-Direct-Sig']);
		const event = await registry.verify(body, headers, 'crypto-direct');
		expect(event).toMatchObject({
			kind: 'payment',
			provider: 'crypto-direct',
			status: 'success',
			paymentId: paid.paymentId,
			amount: 25,
			currency: 'USD',
			metadata: {
				txId: paid.txId,
				atomicAmount: '50000',
				network: 'regtest',
				asset: 'BTC',
				productId: 'shirt',
				confirmations: 2,
			},
		});
		expect(await verify(body)).toEqual(event);
		await expect(registry.verify(body + ' ', headers, 'crypto-direct')).rejects.toThrow();
		await expect(registry.verify(body, {}, 'crypto-direct')).rejects.toThrow();
		await expect(registry.verify(paid, headers, 'crypto-direct')).rejects.toThrow();
	});
	it.each([
		{ provider: 'bitcoin' },
		{ asset: 'BCH' },
		{ network: 'testnet' },
		{ status: 'pending' },
		{ amount: 0 },
		{ amount: 1.001 },
		{ atomicAmount: '-1' },
		{ confirmations: 0 },
		{ confirmations: 1.1 },
		{ timestamp: 1 },
		{ timestamp: Date.now() + 600000 },
		{ txId: 'missing' },
		{ words: 'extra' },
		{ paymentId: '' },
	])('refuses signed invalid evidence %j', async (change) => {
		await expect(verify(JSON.stringify({ ...paid, ...change }))).rejects.toThrow();
	});
	it('rejects missing credentials, malformed payloads and invalid signatures', async () => {
		expect(() => createCryptoDirectVerifier({ hmacSecret: ' ' })).toThrow(/hmacSecret/);
		await expect(verify('{')).rejects.toThrow();
		await expect(verify('null')).rejects.toThrow();
		await expect(verify(JSON.stringify(paid), signature('{}'))).rejects.toThrow();
	});
});

describe('Bitcoin network selection', () => {
	const liveAddress = bech32.encode('bc', bech32.decode(address).words);
	const live = { ...instructions, address: liveAddress, network: 'mainnet' } as const;
	const checkoutEndpoint = 'https://shop.example/checkout';
	it('only presents a matching native Bitcoin address after explicit selection', async () => {
		const onInstructions = vi.fn(),
			onError = vi.fn();
		for (const reply of [
			instructions,
			{ ...live, address },
			{ ...live, network: 'regtest' },
			{ ...live, address: liveAddress.slice(0, -1) + '!' },
			live,
		]) {
			const fetcher = vi.fn(async () => Response.json(reply));
			const direct = createCryptoDirectProvider({
				...config,
				checkoutEndpoint,
				network: 'mainnet',
				fetcher,
				onInstructions,
			});
			await direct.initiate(invoice, { onError, onSuccess: vi.fn() });
			expect(fetcher).toHaveBeenCalledWith(
				checkoutEndpoint,
				expect.objectContaining({
					body: JSON.stringify({
						productId: 'shirt',
						retryKey: 'attempt-1',
						asset: 'BTC',
						network: 'mainnet',
					}),
				}),
			);
		}
		expect(onError).toHaveBeenCalledTimes(4);
		expect(onInstructions).toHaveBeenCalledOnce();
		expect(onInstructions).toHaveBeenCalledWith(
			expect.objectContaining({
				network: 'mainnet',
				address: liveAddress,
				uri: 'bitcoin:' + liveAddress + '?amount=0.00050000',
			}),
		);
		const sandbox = checkout(live);
		await sandbox.manager.initiate(invoice);
		expect(sandbox.error).toHaveBeenCalledOnce();
		expect(() =>
			createCryptoDirectProvider({
				...config,
				network: 'mainnet',
				checkoutEndpoint: 'http://localhost:8787/pay',
			}),
		).toThrow();
	});
	it('binds the verifier to its own network even when test credentials coincide', async () => {
		const real = createCryptoDirectVerifier({ hmacSecret: secret, network: 'mainnet' });
		const test = createCryptoDirectVerifier({ hmacSecret: secret });
		const notification = await signCryptoDirectNotification(
			{ ...paid, network: 'mainnet' },
			secret,
		);
		const example = await signCryptoDirectNotification(paid, secret);
		await expect(real(notification.body, notification.headers)).resolves.toMatchObject({
			metadata: { network: 'mainnet' },
		});
		await expect(test(notification.body, notification.headers)).rejects.toThrow();
		await expect(real(example.body, example.headers)).rejects.toThrow();
	});
});

describe('Monero checkout', () => {
	const practice =
		'74CPPhfymmkU3NN1VpFRndSukeyEb3Xpv8qZjjsoJZnTYpDYceuUTpog13D7qPxpviS7J29bSgSkR11hFFoXWk2yNb7yy2v';
	const liveAddress =
		'84QRUYawRNrU3NN1VpFRndSukeyEb3Xpv8qZjjsoJZnTYpDYceuUTpog13D7qPxpviS7J29bSgSkR11hFFoXWk2yNdsR9WF';
	const mainAddress =
		'42ey1afDFnn4886T7196doS9GPMzexD9gXpsZJDwVjeRVdFCSoHnv7KPbBeGpzJBzHRCAs9UxqeoyFQMYbqSWYTfJJQAWDm';
	const monero = {
		...instructions,
		asset: 'XMR',
		network: 'stagenet',
		address: practice,
		atomicAmount: '67340000000',
	} as const;
	const live = { ...monero, network: 'mainnet', address: liveAddress } as const;
	const checkoutEndpoint = 'https://shop.example/checkout';

	async function attempt(reply: unknown, network?: 'stagenet' | 'mainnet') {
		const onInstructions = vi.fn(),
			onError = vi.fn(),
			onPending = vi.fn();
		const fetcher = vi.fn(async () => Response.json(reply));
		const direct = createCryptoDirectProvider({
			...config,
			checkoutEndpoint,
			asset: 'XMR',
			...(network ? { network } : {}),
			fetcher,
			onInstructions,
		});
		await direct.initiate(invoice, { onError, onPending, onSuccess: vi.fn() });
		return { onInstructions, onError, onPending, fetcher };
	}

	it('asks for Monero on its practice network by default and shows the exact amount', async () => {
		const { onInstructions, onError, onPending, fetcher } = await attempt(monero);
		expect(fetcher).toHaveBeenCalledWith(
			checkoutEndpoint,
			expect.objectContaining({
				body: JSON.stringify({
					productId: 'shirt',
					retryKey: 'attempt-1',
					asset: 'XMR',
					network: 'stagenet',
				}),
			}),
		);
		expect(onError).not.toHaveBeenCalled();
		expect(onInstructions).toHaveBeenCalledWith(
			expect.objectContaining({
				asset: 'XMR',
				address: practice,
				amountText: '0.067340000000',
				uri: 'monero:' + practice + '?tx_amount=0.067340000000',
			}),
		);
		expect(onPending).toHaveBeenCalledWith(
			expect.objectContaining({
				status: 'pending',
				metadata: expect.objectContaining({ asset: 'XMR', network: 'stagenet' }),
			}),
		);
	});

	it('presents a real payment only for a matching Monero subaddress', async () => {
		const shown = await attempt(live, 'mainnet');
		expect(shown.onError).not.toHaveBeenCalled();
		expect(shown.onInstructions).toHaveBeenCalledWith(
			expect.objectContaining({
				network: 'mainnet',
				uri: 'monero:' + liveAddress + '?tx_amount=0.067340000000',
			}),
		);
		for (const reply of [
			{ ...live, address: practice },
			{ ...live, address: mainAddress },
			{ ...live, address: liveAddress.slice(0, -1) },
			{ ...live, address: liveAddress.slice(0, -1) + '0' },
			{ ...live, address: '8' + '1'.repeat(94) },
			{ ...live, address },
			{ ...live, network: 'stagenet' },
			{ ...live, network: 'regtest' },
			{ ...live, asset: 'BTC' },
		]) {
			const refused = await attempt(reply, 'mainnet');
			expect(refused.onError).toHaveBeenCalledOnce();
			expect(refused.onInstructions).not.toHaveBeenCalled();
		}
		expect((await attempt(live)).onError).toHaveBeenCalledOnce();
	});

	it('keeps each coin on its own networks', async () => {
		expect(() =>
			createCryptoDirectProvider({ ...config, asset: 'XMR', network: 'regtest' }),
		).toThrow();
		expect(() => createCryptoDirectProvider({ ...config, network: 'stagenet' })).toThrow();
		expect(() => createCryptoDirectProvider({ ...config, asset: 'ETH' as 'XMR' })).toThrow();
		const bitcoin = checkout(monero);
		await bitcoin.manager.initiate(invoice);
		expect(bitcoin.error).toHaveBeenCalledOnce();
	});

	it('verifies a signed Monero update on its own network only', async () => {
		const settled = {
			...paid,
			asset: 'XMR',
			network: 'stagenet',
			atomicAmount: '67340000000',
		} as const;
		const practiceCheck = createCryptoDirectVerifier({ hmacSecret: secret, network: 'stagenet' });
		const real = createCryptoDirectVerifier({ hmacSecret: secret, network: 'mainnet' });
		const update = await signCryptoDirectNotification(settled, secret);
		await expect(practiceCheck(update.body, update.headers)).resolves.toMatchObject({
			kind: 'payment',
			metadata: { asset: 'XMR', network: 'stagenet', atomicAmount: '67340000000' },
		});
		await expect(real(update.body, update.headers)).rejects.toThrow();
		await expect(
			signCryptoDirectNotification({ ...settled, network: 'regtest' }, secret),
		).rejects.toThrow();
		await expect(
			signCryptoDirectNotification({ ...paid, network: 'stagenet' }, secret),
		).rejects.toThrow();
		expect(() =>
			createCryptoDirectVerifier({ hmacSecret: secret, network: 'testnet' as 'stagenet' }),
		).toThrow();
	});
});
