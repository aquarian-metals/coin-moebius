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
		expect(() => createCryptoDirectProvider({ ...config, asset: 'BCH' as 'XMR' })).toThrow();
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
			createCryptoDirectVerifier({ hmacSecret: secret, network: 'signet' as 'stagenet' }),
		).toThrow();
	});
});

describe('Ethereum checkout', () => {
	const seller = '0x52908400098527886E0F7030069857D2E4169EE7';
	const reference = '00112233445566778899aabbccddeeff';
	const ether = {
		...instructions,
		asset: 'ETH',
		network: 'sepolia',
		address: seller,
		atomicAmount: '16600000000000000',
		reference,
	} as const;
	const dollars = {
		...ether,
		asset: 'USDC',
		network: 'mainnet',
		atomicAmount: '25000000',
	} as const;
	const checkoutEndpoint = 'https://shop.example/checkout';

	async function attempt(
		reply: unknown,
		asset: 'ETH' | 'USDC' | 'USDT' | 'DAI' | 'PAXG' | 'XAUT',
		network?: 'sepolia' | 'mainnet',
	) {
		const onInstructions = vi.fn(),
			onError = vi.fn(),
			onPending = vi.fn();
		const fetcher = vi.fn(async () => Response.json(reply));
		const direct = createCryptoDirectProvider({
			...config,
			checkoutEndpoint,
			asset,
			...(network ? { network } : {}),
			fetcher,
			onInstructions,
		});
		await direct.initiate(invoice, { onError, onPending, onSuccess: vi.fn() });
		return { onInstructions, onError, onPending, fetcher };
	}

	it('asks for ETH on Sepolia by default and puts the order reference in the transaction data', async () => {
		const { onInstructions, onError, onPending, fetcher } = await attempt(ether, 'ETH');
		expect(fetcher).toHaveBeenCalledWith(
			checkoutEndpoint,
			expect.objectContaining({
				body: JSON.stringify({
					productId: 'shirt',
					retryKey: 'attempt-1',
					asset: 'ETH',
					network: 'sepolia',
				}),
			}),
		);
		expect(onError).not.toHaveBeenCalled();
		expect(onInstructions).toHaveBeenCalledWith(
			expect.objectContaining({
				asset: 'ETH',
				address: seller,
				amountText: '0.016600000000000000',
				uri: '',
				reference,
				transaction: {
					chainId: '0xaa36a7',
					to: seller,
					value: '0x3af99caf458000',
					data: '0x' + reference,
				},
			}),
		);
		expect(onPending).toHaveBeenCalledWith(
			expect.objectContaining({
				metadata: expect.objectContaining({ asset: 'ETH', network: 'sepolia' }),
			}),
		);
	});

	it('sends a coin through its pinned contract with the reference after the transfer', async () => {
		const { onInstructions, onError } = await attempt(dollars, 'USDC', 'mainnet');
		expect(onError).not.toHaveBeenCalled();
		expect(onInstructions).toHaveBeenCalledWith(
			expect.objectContaining({
				amountText: '25.000000',
				transaction: {
					chainId: '0x1',
					to: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48',
					value: '0x0',
					data:
						'0xa9059cbb' +
						'00000000000000000000000052908400098527886e0f7030069857d2e4169ee7' +
						'00000000000000000000000000000000000000000000000000000000017d7840' +
						reference,
				},
			}),
		);
		const practice = await attempt({ ...dollars, network: 'sepolia' }, 'USDC');
		expect(practice.onInstructions).toHaveBeenCalledWith(
			expect.objectContaining({
				transaction: expect.objectContaining({
					chainId: '0xaa36a7',
					to: '0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238',
				}),
			}),
		);
	});

	it.each([
		['USDT', '0xdAC17F958D2ee523a2206206994597C13D831ec7', '25000000'],
		['DAI', '0x6B175474E89094C44Da98b954EedeAC495271d0F', '25000000000000000000'],
		['PAXG', '0x45804880De22913dAFE09f4980848ECE6EcbAf78', '6920000000000000'],
		['XAUT', '0x68749665FF8D2d112Fa859AA293F07A622782F38', '6920'],
	] as const)('pins %s to its contract on mainnet only', async (asset, contract, atomicAmount) => {
		const reply = { ...dollars, asset, atomicAmount };
		const shown = await attempt(reply, asset);
		expect(shown.fetcher).toHaveBeenCalledWith(
			checkoutEndpoint,
			expect.objectContaining({ body: expect.stringContaining('"network":"mainnet"') }),
		);
		expect(shown.onInstructions).toHaveBeenCalledWith(
			expect.objectContaining({ transaction: expect.objectContaining({ to: contract }) }),
		);
		expect(() => createCryptoDirectProvider({ ...config, asset, network: 'sepolia' })).toThrow();
	});

	it.each([
		{ reference: undefined },
		{ reference: reference.toUpperCase() },
		{ reference: reference.slice(2) },
		{ reference: reference + '00' },
		{ reference: 7 },
		{ address: seller.slice(0, -1) },
		{ address: seller.slice(2) },
		{ address: '0x' + '0'.repeat(40) },
		{ address },
		{ network: 'regtest' },
		{ network: 'mainnet' },
		{ asset: 'USDC' },
		{ atomicAmount: '1' + '0'.repeat(27) + '1' },
		{ atomicAmount: '0' },
		{ memo: 'extra' },
	])('refuses changed Ethereum instructions %j', async (change) => {
		const reply = Object.fromEntries(
			Object.entries({ ...ether, ...change }).filter(([, value]) => value !== undefined),
		);
		const refused = await attempt(reply, 'ETH');
		expect(refused.onError).toHaveBeenCalledOnce();
		expect(refused.onInstructions).not.toHaveBeenCalled();
	});

	it('keeps the reference out of Bitcoin and Monero instructions', async () => {
		const bitcoin = checkout({ ...instructions, reference });
		await bitcoin.manager.initiate(invoice);
		expect(bitcoin.error).toHaveBeenCalledOnce();
		const limit = await attempt(
			{ ...dollars, atomicAmount: '1000000000000001' },
			'USDC',
			'mainnet',
		);
		expect(limit.onError).toHaveBeenCalledOnce();
	});

	it('verifies a signed Ethereum update on its own network only', async () => {
		const settled = {
			...paid,
			asset: 'DAI',
			network: 'mainnet',
			atomicAmount: '25000000000000000000',
		} as const;
		const real = createCryptoDirectVerifier({ hmacSecret: secret, network: 'mainnet' });
		const practiceCheck = createCryptoDirectVerifier({ hmacSecret: secret, network: 'sepolia' });
		const update = await signCryptoDirectNotification(settled, secret);
		await expect(real(update.body, update.headers)).resolves.toMatchObject({
			kind: 'payment',
			metadata: { asset: 'DAI', network: 'mainnet', atomicAmount: '25000000000000000000' },
		});
		await expect(practiceCheck(update.body, update.headers)).rejects.toThrow();
		const test = await signCryptoDirectNotification(
			{ ...paid, asset: 'ETH', network: 'sepolia', atomicAmount: '16600000000000000' },
			secret,
		);
		await expect(practiceCheck(test.body, test.headers)).resolves.toMatchObject({
			metadata: { asset: 'ETH', network: 'sepolia' },
		});
		await expect(
			signCryptoDirectNotification({ ...settled, network: 'sepolia' }, secret),
		).rejects.toThrow();
		await expect(
			signCryptoDirectNotification({ ...paid, atomicAmount: '25000000000000000000' }, secret),
		).rejects.toThrow();
	});
});

describe('Zano checkout', () => {
	const orderAddress =
		'iZ285wzfsbjXYEgZVuDeFy74GFtYDFbvrFSJpL6TJQ3Z1mxZaKQLZsJHyVuCH4pQSr3rQunoH7cE4bjJSWmJqWSnKu6rPqXZ8HB1VxSHXVZR';
	const walletAddress =
		'ZxCdxeu7oYRXYEgZVuDeFy74GFtYDFbvrFSJpL6TJQ3Z1mxZaKQLZsJHyVuCH4pQSr3rQunoH7cE4bjJSWmJqWSn1yGLxsfJH';
	const moneroAddress =
		'84QRUYawRNrU3NN1VpFRndSukeyEb3Xpv8qZjjsoJZnTYpDYceuUTpog13D7qPxpviS7J29bSgSkR11hFFoXWk2yNdsR9WF';
	const zanoCoin = 'd6329b5b1f7c0805b5c345f4957554002a2f557845f64d7645dae0e051a6498a';
	const freedomDollar = {
		testnet: '625829188fa787fb71153aa09d251c162be072eaf5402888032d014d7ad4bf9e',
		mainnet: '86143388bd056a8f0bab669f78f14873fac8e2dd8d57898cdb725a2d5e2e4f8f',
	};
	const zano = {
		...instructions,
		asset: 'ZANO',
		network: 'testnet',
		address: orderAddress,
		atomicAmount: '10720000000000',
	} as const;
	const dollars = { ...zano, asset: 'FUSD', atomicAmount: '250000' } as const;
	const checkoutEndpoint = 'https://shop.example/checkout';

	async function attempt(
		reply: unknown,
		asset: 'ZANO' | 'FUSD' = 'ZANO',
		network?: 'testnet' | 'mainnet',
	) {
		const onInstructions = vi.fn(),
			onError = vi.fn(),
			onPending = vi.fn();
		const fetcher = vi.fn(async () => Response.json(reply));
		const direct = createCryptoDirectProvider({
			...config,
			checkoutEndpoint,
			asset,
			...(network ? { network } : {}),
			fetcher,
			onInstructions,
		});
		await direct.initiate(invoice, { onError, onPending, onSuccess: vi.fn() });
		return { onInstructions, onError, onPending, fetcher };
	}

	it('asks for ZANO on its practice network by default and shows the exact amount', async () => {
		const { onInstructions, onError, onPending, fetcher } = await attempt(zano);
		expect(fetcher).toHaveBeenCalledWith(
			checkoutEndpoint,
			expect.objectContaining({
				body: JSON.stringify({
					productId: 'shirt',
					retryKey: 'attempt-1',
					asset: 'ZANO',
					network: 'testnet',
				}),
			}),
		);
		expect(onError).not.toHaveBeenCalled();
		expect(onInstructions).toHaveBeenCalledWith(
			expect.objectContaining({
				asset: 'ZANO',
				address: orderAddress,
				amountText: '10.720000000000',
				uri:
					'zano:action=send&address=' +
					orderAddress +
					'&amount=10.720000000000&asset_id=' +
					zanoCoin,
			}),
		);
		expect(onPending).toHaveBeenCalledWith(
			expect.objectContaining({
				status: 'pending',
				metadata: expect.objectContaining({ asset: 'ZANO', network: 'testnet' }),
			}),
		);
	});

	it('names Freedom Dollar by its own ID on each network, with four decimals', async () => {
		for (const network of ['testnet', 'mainnet'] as const) {
			const shown = await attempt({ ...dollars, network }, 'FUSD', network);
			expect(shown.onError).not.toHaveBeenCalled();
			expect(shown.onInstructions).toHaveBeenCalledWith(
				expect.objectContaining({
					asset: 'FUSD',
					network,
					amountText: '25.0000',
					uri:
						'zano:action=send&address=' +
						orderAddress +
						'&amount=25.0000&asset_id=' +
						freedomDollar[network],
				}),
			);
		}
	});

	it('presents a payment only for an integrated Zano address of the chosen coin and network', async () => {
		const live = { ...zano, network: 'mainnet' } as const;
		expect((await attempt(live, 'ZANO', 'mainnet')).onError).not.toHaveBeenCalled();
		for (const reply of [
			{ ...live, address: walletAddress },
			{ ...live, address: moneroAddress },
			{ ...live, address: orderAddress.slice(0, -1) },
			{ ...live, address: orderAddress + '1' },
			{ ...live, address: 'iZ' + '1'.repeat(106) },
			{ ...live, address },
			{ ...live, network: 'testnet' },
			{ ...live, network: 'stagenet' },
			{ ...live, asset: 'FUSD' },
			{ ...live, asset: 'XMR' },
			{ ...live, reference: 'ab'.repeat(16) },
		]) {
			const refused = await attempt(reply, 'ZANO', 'mainnet');
			expect(refused.onError).toHaveBeenCalledOnce();
			expect(refused.onInstructions).not.toHaveBeenCalled();
		}
		expect((await attempt(live)).onError).toHaveBeenCalledOnce();
		expect(() =>
			createCryptoDirectProvider({ ...config, asset: 'ZANO', network: 'regtest' }),
		).toThrow();
		expect(() =>
			createCryptoDirectProvider({ ...config, asset: 'FUSD', network: 'sepolia' }),
		).toThrow();
		expect(() => createCryptoDirectProvider({ ...config, network: 'testnet' })).toThrow();
	});

	it('verifies a signed Zano update on its own network only', async () => {
		const settled = {
			...paid,
			asset: 'FUSD',
			network: 'mainnet',
			atomicAmount: '250000',
		} as const;
		const real = createCryptoDirectVerifier({ hmacSecret: secret, network: 'mainnet' });
		const practiceCheck = createCryptoDirectVerifier({ hmacSecret: secret, network: 'testnet' });
		const update = await signCryptoDirectNotification(settled, secret);
		await expect(real(update.body, update.headers)).resolves.toMatchObject({
			kind: 'payment',
			metadata: { asset: 'FUSD', network: 'mainnet', atomicAmount: '250000' },
		});
		await expect(practiceCheck(update.body, update.headers)).rejects.toThrow();
		const test = await signCryptoDirectNotification(
			{ ...paid, asset: 'ZANO', network: 'testnet', atomicAmount: '10720000000000' },
			secret,
		);
		await expect(practiceCheck(test.body, test.headers)).resolves.toMatchObject({
			metadata: { asset: 'ZANO', network: 'testnet' },
		});
		await expect(
			signCryptoDirectNotification({ ...settled, network: 'sepolia' }, secret),
		).rejects.toThrow();
		await expect(
			signCryptoDirectNotification({ ...paid, network: 'testnet' }, secret),
		).rejects.toThrow();
	});

	it('accepts up to one million whole coins and refuses more', async () => {
		const zanoOrder = { ...paid, asset: 'ZANO', network: 'mainnet' } as const;
		const dollarOrder = { ...paid, asset: 'FUSD', network: 'mainnet' } as const;
		await expect(
			signCryptoDirectNotification({ ...zanoOrder, atomicAmount: '1' + '0'.repeat(18) }, secret),
		).resolves.toBeDefined();
		await expect(
			signCryptoDirectNotification({ ...dollarOrder, atomicAmount: '1' + '0'.repeat(10) }, secret),
		).resolves.toBeDefined();
		await expect(
			signCryptoDirectNotification(
				{ ...zanoOrder, atomicAmount: '1' + '0'.repeat(17) + '1' },
				secret,
			),
		).rejects.toThrow();
		await expect(
			signCryptoDirectNotification(
				{ ...dollarOrder, atomicAmount: '1' + '0'.repeat(9) + '1' },
				secret,
			),
		).rejects.toThrow();
	});
});
