import { describe, expect, it, vi } from 'vitest';
import { createBTCPayServer, type BTCPayOrder, type BTCPayRoute } from '../src/server.js';

const terms = { orderId: 'test_order', orderToken: 'test_token', amount: '24.00', currency: 'USD' };
const { orderId, orderToken } = terms;
const lightning = {
	'BTC-LN':
		'lntb10p1pj48ugqpp5tm893n7s69u5r35hhe8e7pajap43ru77r6txf5trzwdmykylufpssp5wkpedem8fp6zq65ruxwv27w4zqng739wd7qffhxrdtmvq8tcj90sdqj2dzykgrxd9u8gatjv5cqpj9qrsgqh6hglma0l0sy5pndw4xsxfw3x5vwzzmwvy0t8ytnnkdr0qw52w4y8xprl4hn53hxucwkyln25kt3367vpkgdcf3m98ccc0kl0k6g7mgpq0eacs',
	'GRS-LN':
		'lntgrs10p1pj48ugqpp5n4y6k4ke06dm9srcfpjv60x03x4de8hcnp655rpvffs4c7a0p43qsp5hhfggplmm07eqnf6yefs0un3aks5z9mkyvapalj8xwug4nzjxjmqdqj2dzykgrxd9u8gatjv5cqpj9qrsgqxve3yag6jzhm9kp7d3hd07e695enl3aswm2wqw3laz4gslak78rsval8ysy9s7hxdyqyf3zztwhny5q9h9682zmq4u046ya88e3e5nqp6fpvjz',
};

function sample(
	currency: string,
	network: string,
	scale: number,
	assetId?: string,
	ln?: keyof typeof lightning,
) {
	const methodId =
		currency === 'ETH'
			? 'ETH-SEPOLIA'
			: (ln ?? 'TEST-' + currency + '-' + network.replaceAll(' ', ''));
	const identity = { methodId, currency, network, ...(assetId && { assetId }) };
	const destination =
		currency === 'ETH' ? '0x' + 'a'.repeat(40) : ln ? lightning[ln] : 'fixture_' + methodId;
	const amount = '0.' + '0'.repeat(scale - 1) + '1';
	const route: BTCPayRoute = {
		...identity,
		scale,
		checkQuote: (quote) =>
			quote.destination === destination &&
			quote.amount === amount &&
			quote.method.network === network &&
			quote.method.assetId === assetId,
	};
	const method = {
		paymentMethodId: methodId,
		currency,
		network,
		assetId,
		destination,
		amount,
		due: amount,
		activated: true,
		paymentMethodPaid: '0',
		totalPaid: '0',
		payments: [],
	};
	return { identity, route, method, ln };
}

const samples = [
	sample('BTC', 'Bitcoin', 8),
	sample('BTC', 'Bitcoin Lightning', 11, undefined, 'BTC-LN'),
	sample('LTC', 'Litecoin', 8),
	sample('DOGE', 'Dogecoin', 8),
	sample('DASH', 'Dash', 8),
	sample('GRS', 'Groestlcoin', 8),
	sample('GRS', 'Groestlcoin Lightning', 11, undefined, 'GRS-LN'),
	sample('MONA', 'Monacoin', 8),
	sample('LBTC', 'Liquid', 8),
	sample('USDt', 'Liquid', 8, 'test_liquid_asset'),
	sample('USDt', 'TRON', 6, 'test_tron_contract'),
	sample('USDt', 'Ethereum', 6, 'test_eth_contract'),
	sample('USDt', 'Polygon', 6, 'test_polygon_contract'),
	sample('USDt', 'Solana', 6, 'test_sol_mint'),
	sample('USDC', 'Solana', 6, 'test_usdc_mint'),
	sample('USDC', 'Ethereum', 6, 'test_usdc_contract'),
	sample('ETH', 'testnet', 18),
	sample('SOL', 'Solana', 9),
	sample('XMR', 'Monero', 12),
	sample('ZEC', 'Zcash', 8),
	sample('DCR', 'Decred', 8),
	sample('XNO', 'Nano', 30),
	sample('XCH', 'Chia', 12),
	sample('ZANO', 'Zano', 12),
	sample('fUSD', 'Zano', 4, 'test_zano_fusd'),
	sample('USDz', 'Zano', 6, 'test_zano_usdz'),
	sample('BTCz', 'Zano', 8, 'test_zano_btcz'),
	sample('BDX', 'Beldex', 9),
	sample('BTG', 'Bitcoin Gold', 8),
	sample('FTC', 'Feathercoin', 8),
	sample('BTX', 'Bitcore', 8),
	sample('VIA', 'Viacoin', 8),
];

function fixture(routes: BTCPayRoute[], paymentMethods: unknown[]) {
	let saved: BTCPayOrder | null = null;
	const expirationTime = Math.floor(Date.now() / 1000) + 900;
	const server = createBTCPayServer({
		serverUrl: 'https://inventory.example.test',
		storeId: 'store',
		connectionId: 'test_server',
		generation: '1',
		apiKey: 'fixture',
		mode: 'test',
		routes,
		orders: {
			async load() {
				return structuredClone(saved);
			},
			async save(order, revision) {
				if ((saved?.revision ?? null) !== revision) return false;
				saved = structuredClone(order);
				return true;
			},
		},
		fetcher: async () =>
			Response.json({
				id: 'invoice',
				storeId: 'store',
				type: 'Standard',
				metadata: { orderId },
				status: 'New',
				amount: terms.amount,
				currency: terms.currency,
				paidAmount: '0',
				additionalStatus: 'None',
				expirationTime,
				paymentMethods,
			}),
	});
	return {
		server,
		select: (methodId: string) => server.selectMethod(orderId, orderToken, methodId),
	};
}

describe('Synthetic invoice inventory with fixture method IDs and configured asset scales', () => {
	it.each(samples)(
		'preserves $identity.currency on $identity.network down to one small unit',
		async ({ identity, route, method, ln }) => {
			if (ln) vi.spyOn(Date, 'now').mockReturnValue(1_700_000_000_000);
			const offered = { ...method };
			const { server, select } = fixture([route], [offered]);
			expect(await server.create(terms)).toMatchObject({ state: 'choose', methods: [identity] });
			const result = await select(identity.methodId);
			if (result.state !== 'instructions') throw new Error('Expected wallet instructions');
			expect(result.instructions).toMatchObject({
				...identity,
				amount: method.amount,
				destination: method.destination,
			});
			if (ln) expect(result.instructions.uri).toBe('lightning:' + lightning[ln]);
			if (identity.currency === 'ETH')
				expect(result.instructions.uri).toBe(
					'ethereum:' + method.destination + '@11155111?value=1',
				);
			if (identity.assetId) expect(result.instructions.uri).toBeUndefined();
			if (identity.currency === 'XMR')
				expect(result.instructions.uri).toBe(
					'monero:' + method.destination + '?tx_amount=' + method.amount,
				);
			offered.due = offered.amount = method.amount + '1';
			await expect(select(identity.methodId)).rejects.toThrow(/PRECISION_LOSS|INVALID_AMOUNT/);
		},
	);

	it('keeps unknown, hosted, LNURL and Grin exchanges in inventory and out of wallet choices', async () => {
		const { identity, route, method } = samples[0];
		const unavailable = [
			['TEST-UNKNOWN', null],
			['TEST-HOSTED', 'USD'],
			['BTC-LNURL', 'BTC'],
			['GRIN-CHAIN', 'GRIN'],
		] as const;
		const others = unavailable.map(([paymentMethodId, currency]) => ({
			...method,
			paymentMethodId,
			currency,
			destination: null,
			paymentLink: 'https://checkout.example.test',
		}));
		const { server, select } = fixture([route], [method, ...others]);
		expect(await server.create(terms)).toEqual({
			...terms,
			version: 1,
			state: 'choose',
			methods: [identity],
		});
		expect(await server.inventory(orderId, orderToken)).toEqual([
			{ methodId: identity.methodId, currency: 'BTC', activated: true, configured: true },
			...unavailable.map(([methodId, currency]) => ({
				methodId,
				currency,
				activated: true,
				configured: false,
			})),
		]);
		for (const [id] of unavailable) await expect(select(id)).rejects.toThrow('METHOD_NOT_OFFERED');
		expect(await select(identity.methodId)).toMatchObject({ state: 'instructions' });
	});

	it.each(['BTC-LNURL', 'GRIN-CHAIN'])(
		'requires a separate exchange for %s even if a route is configured',
		(methodId) => {
			expect(() => fixture([{ ...samples[0].route, methodId }], [])).toThrow('EXCHANGE_REQUIRED');
		},
	);

	it('keeps an incomplete payment method from producing instructions', async () => {
		const { route, method } = samples[1];
		const { server, select } = fixture([route], [{ ...method, destination: null }]);
		await server.create(terms);
		await expect(select(route.methodId)).rejects.toThrow('MISSING_DESTINATION');
		expect(await server.status(orderId, orderToken)).toMatchObject({ state: 'choose' });
	});

	it('declines a Lightning request belonging to another network', async () => {
		const { route, method } = samples[1];
		const { server, select } = fixture([route], [{ ...method, destination: lightning['GRS-LN'] }]);
		await server.create(terms);
		await expect(select(route.methodId)).rejects.toThrow('UNVERIFIED_QUOTE');
	});
});
