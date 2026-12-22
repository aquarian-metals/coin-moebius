import { describe, it, expect, vi } from 'vitest';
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
