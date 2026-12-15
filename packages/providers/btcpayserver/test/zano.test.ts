import { describe, expect, it, vi } from 'vitest';
import { createBTCPayServerProvider } from '../src/index.js';
import { decodeZanoDestination } from '../src/server.js';

const destination =
	'iZ2EEMZWeKBRvbHrvebi5fgBLXDWukJ3VRXk6PENQ4orUTRfh11EHjCgCBxokeg5FEPHumvqJ76ikKHnD43iGjsECvV53PeAEkM3CLGRmST3';
const secondDestination =
	'iZ2EMyPD7g28hgBfboZeCENaYrHBYZ1bLFi5cgWvn4WJLaxfgs4kqG6cJi9ai2zrXWSCpsvRXit14gKjeijx6YPCLJEv6Fx4rVm1hdAGQFis';
const assetId = '86143388bd056a8f0bab669f78f14873fac8e2dd8d57898cdb725a2d5e2e4f8f';
const native = { methodId: 'ZANO-CHAIN', currency: 'ZANO', network: 'mainnet' };
const dollar = { methodId: 'ZANOFUSD-CHAIN', currency: 'ZANOFUSD', network: 'mainnet', assetId };
const amount = '24.0001';
const expiresAt = Date.now() + 600_000;
const zanoLink = 'zano:action=send&address=' + destination + '&amount=' + amount;
const uri = zanoLink + '&asset_id=' + assetId;
const instructions = { ...dollar, destination, amount, uri, expiresAt };
const order = { version: 1, orderId: 'test', orderToken: 'token', amount, currency: 'USD' };

function checkout(...responses: unknown[]) {
	const onState = vi.fn();
	const client = createBTCPayServerProvider({
		checkoutEndpoint: '/checkout',
		retryKey: 'retry',
		fetcher: async () => Response.json(responses.shift()),
		onState,
	});
	return { client, onState };
}

function present(payment: unknown) {
	return checkout({ ...order, state: 'instructions', instructions: payment }).client.create('book');
}

describe('BTCPay Zano 1.2.3 wallet links', () => {
	it('decodes the eight-byte payment ID in the Zano exchange guide example', () => {
		const bytes = decodeZanoDestination(destination);
		expect(bytes).toHaveLength(78);
		expect(bytes.slice(0, 2)).toEqual(Uint8Array.of(0xf8, 0x6c));
		expect(Buffer.from(bytes.slice(66, 74)).toString('hex')).toBe('1dfe5a88ff9effb3');
		expect(Buffer.from(bytes.slice(74)).toString('hex')).toBe('bc1a176a');
	});

	it.each([
		destination.slice(1),
		destination + '1',
		'1' + destination.slice(1),
		destination.replace('EMZ', 'E0Z'),
		destination.slice(0, 11) + 'z'.repeat(11) + destination.slice(22),
		destination.slice(0, -9) + 'z'.repeat(9),
	])('rejects malformed integrated addresses and overflowing blocks', async (address) => {
		expect(() => decodeZanoDestination(address)).toThrow('INVALID_DESTINATION');
		await expect(present({ ...instructions, destination: address })).rejects.toThrow(
			'INVALID_DESTINATION',
		);
	});

	it.each(['mainnet', 'testnet'])(
		'uses native ZANO without an asset parameter on %s',
		async (network) => {
			const method = { ...native, network };
			const payment = { ...method, amount, destination, uri: zanoLink, expiresAt };
			await expect(present(payment)).resolves.toEqual({
				...order,
				state: 'instructions',
				instructions: payment,
			});
			await expect(present({ ...payment, uri })).rejects.toThrow('INVALID_WALLET_LINK');
		},
	);

	it('binds the test Freedom Dollar ID to its own network and link', async () => {
		const testId = '625829188fa787fb71153aa09d251c162be072eaf5402888032d014d7ad4bf9e';
		const payment = {
			...instructions,
			network: 'testnet',
			assetId: testId,
			uri: zanoLink + '&asset_id=' + testId,
		};
		await expect(present(payment)).resolves.toMatchObject({ instructions: payment });
		for (const bad of [
			{ uri },
			{ network: 'mainnet' },
			{ assetId },
			{ currency: 'OTHER', methodId: 'OTHER-CHAIN' },
		])
			await expect(present({ ...payment, ...bad })).rejects.toThrow();
	});
	it('binds the exact Freedom Dollar ID to the mainnet link', async () => {
		await expect(present(instructions)).resolves.toEqual({
			...order,
			state: 'instructions',
			instructions,
		});
	});

	it.each([
		{ ...native, network: 'regtest' },
		{ ...native, assetId },
		{ ...native, currency: 'BTC' },
		{ ...native, methodId: 'zano-chain' },
		{ ...dollar, methodId: 'ZANO-CHAIN' },
		{ ...dollar, methodId: 'CUSTOM-CHAIN' },
		{ ...dollar, network: 'testnet' },
		{ ...dollar, currency: 'FUSD' },
		{ ...dollar, assetId: undefined },
		{ ...dollar, assetId: assetId.toUpperCase() },
		{ ...dollar, assetId: 'f'.repeat(64) },
	])('rejects an inconsistent method before issuing a link', async (method) => {
		const { client, onState } = checkout({ ...order, state: 'choose', methods: [method] });
		await expect(client.create('book')).rejects.toThrow(/INVALID_ASSET|INVALID_NETWORK/);
		expect(onState).not.toHaveBeenCalled();
		await expect(present({ ...method, destination, amount, uri, expiresAt })).rejects.toThrow(
			/INVALID_ASSET|INVALID_NETWORK/,
		);
	});

	it.each([
		[native, '0.000000000001', '0.0000000000001', '18446744.073709551616'],
		[dollar, '0.0001', '0.00001', '1844674407370955.1616'],
	] as const)(
		'requires positive whole atomic units in range',
		async (method, smallest, fraction, overflow) => {
			const link = method === native ? zanoLink : uri;
			const pay = (value: string) =>
				present({
					...method,
					destination,
					amount: value,
					uri: link.replace(amount, value),
					expiresAt,
				});
			await expect(pay(smallest)).resolves.toMatchObject({
				instructions: { amount: smallest, uri: link.replace(amount, smallest) },
			});
			await expect(pay(fraction)).rejects.toThrow('PRECISION_LOSS');
			for (const invalid of ['0', '1e-4', '1&asset_id=other', overflow]) {
				await expect(pay(invalid)).rejects.toThrow('INVALID_AMOUNT');
			}
		},
	);

	it.each([
		{ uri: undefined },
		{ uri: zanoLink },
		{ uri: uri.replace(assetId, '0'.repeat(64)) },
		{ uri: uri.replace(destination, secondDestination) },
		{ uri: uri.replace(amount, '24.0002') },
		{ uri: uri + '&asset_id=' + assetId },
		{ uri: uri + '&amount=1' },
		{ uri: uri + '#fragment' },
		{ uri: uri.replace('address=', 'address=%20') },
		{ uri: 'zano:' + destination + '?amount=' + amount },
		{ memo: 'paymentId' },
		{ amount: '24.00' },
		{ destination: secondDestination },
	])('rejects changes to the fields shown or sent to the wallet', async (changes) => {
		await expect(present({ ...instructions, ...changes })).rejects.toThrow('INVALID_WALLET_LINK');
	});

	it('keeps the selected method and its first quote even when a replacement is well formed', async () => {
		const pay = { ...order, state: 'instructions', instructions };
		const { client, onState } = checkout(
			{ ...order, state: 'choose', methods: [native, dollar] },
			{ ...pay, instructions: { ...native, amount, destination, uri: zanoLink, expiresAt } },
			pay,
			{
				...pay,
				instructions: {
					...instructions,
					destination: secondDestination,
					uri: uri.replace(destination, secondDestination),
				},
			},
		);
		await client.create('book');
		await expect(client.selectMethod('token', dollar.methodId)).rejects.toThrow('METHOD_MISMATCH');
		await expect(client.selectMethod('token', dollar.methodId)).resolves.toEqual(pay);
		await expect(client.status('token')).rejects.toThrow('QUOTE_CHANGED');
		expect(onState).toHaveBeenCalledTimes(2);
		expect(onState).toHaveBeenLastCalledWith(pay);
	});
});
