import { describe, it, expect } from 'vitest';
import { createBTCPayServerProvider } from '../src/index.js';

function checkout(instructions: unknown) {
	return createBTCPayServerProvider({
		checkoutEndpoint: '/checkout',
		retryKey: 'retry',
		onState: () => undefined,
		fetcher: async () =>
			Response.json({
				version: 1,
				orderToken: 'token',
				orderId: 'order',
				state: 'instructions',
				amount: '24',
				currency: 'USD',
				instructions,
			}),
	}).create('book');
}

const destination = '0xbeef000000000000000000000000000000000123';
const routes = [
	['USDC-ETHEREUM', 'USDC', '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48', 'mainnet', 1],
	['USDT-ETHEREUM', 'USDt', '0xdac17f958d2ee523a2206206994597c13d831ec7', 'mainnet', 1],
	['USDC-SEPOLIA', 'USDC', '0x1c7d4b196cb0c7b01d743fbc6116a902379c7238', 'testnet', 11155111],
	['USDT-SEPOLIA', 'USDt', '0xf02d1af3c9ec13f4e9e986f2de75da96d75a57b0', 'testnet', 11155111],
] as const;

describe('Token payment instructions', () => {
	it.each(routes)(
		'binds %s to the recipient, token, chain and millionths',
		async (methodId, currency, assetId, network, chain) => {
			const method = { methodId, currency, assetId, network };
			const amount = '24.000001';
			const uri =
				'ethereum:' +
				assetId +
				'@' +
				chain +
				'/transfer?address=' +
				destination +
				'&uint256=24000001';
			const input = { ...method, amount, destination, uri, expiresAt: Date.now() + 60000 };
			await expect(checkout(input)).resolves.toMatchObject({ instructions: input });
			for (const invalid of [
				{ assetId: destination },
				{ assetId: undefined },
				{ currency: 'ETH' },
				{ network: network === 'mainnet' ? 'testnet' : 'mainnet' },
				{ methodId: methodId.toLowerCase() },
				{ memo: 'note' },
				{ destination: assetId },
				{ destination: '0x' + '0'.repeat(40) },
				{ destination: '0xgg' },
				{ amount: '24.0000001' },
				{ amount: '24.000002' },
				{ uri: undefined },
				{ uri: uri + '&address=' + assetId },
				{ uri: uri.replace('@' + chain + '/', '@10/') },
				{ uri: uri.replace(assetId, destination) },
			])
				await expect(checkout({ ...input, ...invalid })).rejects.toThrow();
		},
	);

	it.each([
		['SOL', 'mainnet', undefined],
		['SOL', 'devnet', undefined],
		['USDC', 'mainnet', 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'],
		['USDC', 'devnet', '4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU'],
		['USDT', 'mainnet', 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB'],
	] as const)(
		'keeps %s on %s tied to the Solana Pay invoice reference',
		async (currency, network, assetId) => {
			const reference = 'BPFLoaderUpgradeab1e11111111111111111111111';
			const address = 'So11111111111111111111111111111111111111112';
			const amount = '24.000001';
			const uri =
				'solana:' +
				address +
				'?amount=' +
				amount +
				(assetId ? '&spl-token=' + assetId : '') +
				'&reference=' +
				reference;
			const input = {
				methodId: currency + '-SOLANA',
				currency,
				network,
				...(assetId ? { assetId } : {}),
				reference,
				amount,
				uri,
				destination: address,
				expiresAt: Date.now() + 60000,
			};
			await expect(checkout(input)).resolves.toMatchObject({ instructions: input });
			for (const invalid of [
				{ assetId: address },
				{ network: 'testnet' },
				{ reference: undefined },
				{ reference: address },
				{ reference: 'not_base58' },
				{ reference: '1'.repeat(32) },
				{ memo: reference },
				{ amount: '24.0000010001' },
				{ uri: uri.split('&reference')[0] },
				{ uri: uri + '&reference=' + address },
				{ uri: uri.replace(reference, address) },
				{ uri: undefined },
			])
				await expect(checkout({ ...input, ...invalid })).rejects.toThrow();
		},
	);
});

describe('Ethereum native and gold QR codes', () => {
	it.each([
		['ETH-SEPOLIA', 'ETH', undefined, 'testnet', 11155111, 18],
		['ETH-ETHEREUM', 'ETH', undefined, 'mainnet', 1, 18],
		['PAXG-SEPOLIA', 'PAXG', '0xe0d215bc63580325794d858c9c49f61e77704501', 'testnet', 11155111, 18],
		['PAXG-ETHEREUM', 'PAXG', '0x45804880de22913dafe09f4980848ece6ecbaf78', 'mainnet', 1, 18],
		['XAUT-ETHEREUM', 'XAUT', '0x68749665ff8d2d112fa859aa293f07a622782f38', 'mainnet', 1, 6],
	] as const)(
		'validates %s amounts in atomic units',
		async (methodId, currency, assetId, network, chain, scale) => {
			const amount = scale === 6 ? '0.010001' : '0.010000000000000001';
			const atomic = scale === 6 ? '10001' : '10000000000000001';
			const uri = assetId
				? 'ethereum:' +
					assetId +
					'@' +
					chain +
					'/transfer?address=' +
					destination +
					'&uint256=' +
					atomic
				: 'ethereum:' + destination + '@' + chain + '?value=' + atomic;
			const input = {
				methodId,
				currency,
				...(assetId ? { assetId } : {}),
				network,
				amount,
				destination,
				uri,
				expiresAt: Date.now() + 60000,
			};
			await expect(checkout(input)).resolves.toMatchObject({ instructions: input });
			for (const bad of [
				{ assetId: destination },
				{ methodId: methodId.toLowerCase() },
				{ network: 'devnet' },
				{ currency: 'BTC' },
				{ uri: undefined },
				{ uri: uri + '0' },
				{ uri: uri.replace('@' + chain, '@10') },
				{ amount: amount + '1' },
				{ destination: '0x' + '0'.repeat(40) },
				{ destination: '0xe0d215bc63580325794d858c9c49f61e77704501' },
				{ memo: 'bad' },
			]) {
				await expect(checkout({ ...input, ...bad })).rejects.toThrow();
			}
		},
	);
	it.each(['ETH', 'eth', 'PAXG', 'XAUT', 'xaut', 'paxg'])(
		'rejects unverified %s labels',
		async (currency) => {
			await expect(
				checkout({
					methodId: 'OTHER-CHAIN',
					network: 'testnet',
					assetId: destination,
					currency,
					amount: '1',
					destination,
					expiresAt: Date.now() + 60000,
				}),
			).rejects.toThrow('INVALID_ASSET');
		},
	);
	it('refuses a substitute Sepolia gold contract', async () => {
		await expect(
			checkout({
				methodId: 'XAUT-SEPOLIA',
				network: 'testnet',
				assetId: destination,
				currency: 'XAUT',
				amount: '1',
				destination,
				expiresAt: Date.now() + 60000,
			}),
		).rejects.toThrow('INVALID_ASSET');
	});
});
