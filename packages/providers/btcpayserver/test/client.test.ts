import { describe, expect, it, vi } from 'vitest';
import { createPaymentManager } from '@aquarian-metals/coin-moebius-core';
import { createBTCPayServerProvider } from '../src/index.js';
import type { BTCPayCheckout, BTCPayServerProviderConfig } from '../src/index.js';

const order = {
	version: 1,
	orderToken: 'buyer_token',
	orderId: 'public_order_id',
	amount: '24.00',
	currency: 'USD',
} as const;
const bitcoin = { methodId: 'BTC-CHAIN', currency: 'BTC', network: 'Bitcoin' };
const token = {
	methodId: 'USDC-PLUGIN',
	currency: 'USDC',
	network: 'Solana',
	assetId: 'usdc_mint',
};
const choose = { ...order, state: 'choose', methods: [bitcoin, token] } as const;
const instructions = {
	...bitcoin,
	amount: '0.00000001',
	destination: 'bcrt1qtestaddress',
	uri: 'bitcoin:bcrt1qtestaddress?amount=0.00000001',
	expiresAt: Date.now() + 600_000,
};
const pay = { ...order, state: 'instructions', instructions };
const tokenPay = {
	...pay,
	instructions: {
		...token,
		amount: '24.000001',
		destination: 'test_mint_recipient',
		memo: 'purchase_ref',
		expiresAt: instructions.expiresAt,
	},
};
const checking = { ...order, state: 'checking' };
const settled = { ...order, state: 'settled' };
const options = { productId: 'book', amount: 0.01, currency: 'EUR', metadata: { private: true } };
const checkoutEndpoint = '/api/checkout/btcpayserver';
const retryKey = 'purchase_123';

function client(...responses: unknown[]) {
	const fetcher = vi.fn<typeof fetch>(async () => Response.json(responses.shift()));
	const onState = vi.fn<(state: BTCPayCheckout) => void>();
	const config = { checkoutEndpoint, retryKey, onState, fetcher };
	const provider = createBTCPayServerProvider(config);
	const requests = () =>
		fetcher.mock.calls.map(([, init]) =>
			JSON.parse(typeof init?.body === 'string' ? init.body : 'null'),
		);
	return { provider, config, onState, fetcher, requests };
}

describe('BTCPay Server checkout', () => {
	it('reconciles an uncertain choice before allowing another method', async () => {
		const { provider, fetcher } = client(choose, pay, tokenPay);
		await provider.create('book');
		fetcher.mockRejectedValueOnce(new Error('timeout'));
		await expect(provider.selectMethod(order.orderToken, bitcoin.methodId)).rejects.toThrow(
			'CHECKOUT_UNAVAILABLE',
		);
		await expect(provider.selectMethod(order.orderToken, token.methodId)).rejects.toThrow(
			'CHECK_STATUS_FIRST',
		);
		expect(fetcher).toHaveBeenCalledTimes(2);
		expect(await provider.status(order.orderToken)).toEqual(pay);
		expect(await provider.selectMethod(order.orderToken, token.methodId)).toEqual(tokenPay);
	});
	it('reconciles an unreadable successful response only for the requested payment method', async () => {
		const { provider, fetcher, onState } = client(choose, tokenPay, pay);
		await provider.create('book');
		fetcher.mockResolvedValueOnce(new Response('{', { status: 200 }));
		await expect(provider.selectMethod(order.orderToken, bitcoin.methodId)).rejects.toThrow(
			'CHECKOUT_UNAVAILABLE',
		);
		await expect(provider.status(order.orderToken)).rejects.toThrow('METHOD_MISMATCH');
		expect(await provider.status(order.orderToken)).toEqual(pay);
		expect(onState).toHaveBeenCalledTimes(2);
	});
	it.each(['24.00000000000000001', '9007199254740993'])(
		'keeps the rounded price %s out of pending events',
		async (amount) => {
			const { provider, onState } = client({ ...choose, amount });
			const callbacks = { onError: vi.fn(), onSuccess: vi.fn(), onPending: vi.fn() };
			await provider.initiate(options, callbacks);
			expect(callbacks.onPending).not.toHaveBeenCalled();
			expect(callbacks.onError).toHaveBeenCalledOnce();
			expect(onState).not.toHaveBeenCalled();
		},
	);
	it.each(['0.00000001', '0.000000000123', '0.29', '24.00'])(
		'preserves the exact price %s for pending events',
		async (amount) => {
			const { provider } = client({ ...choose, amount });
			const callbacks = { onError: vi.fn(), onSuccess: vi.fn(), onPending: vi.fn() };
			await provider.initiate(options, callbacks);
			expect(callbacks.onPending).toHaveBeenCalledWith(
				expect.objectContaining({ amount: Number(amount), metadata: { exactAmount: amount } }),
			);
		},
	);
	it.each(['refused', 'invalid', 'uncertain'])(
		'retains the previous quote after a %s switch',
		async (problem) => {
			const { provider, fetcher, onState } = client(choose, pay, pay, tokenPay);
			await provider.create('book');
			await provider.selectMethod(order.orderToken, bitcoin.methodId);
			if (problem === 'uncertain') fetcher.mockRejectedValueOnce(new Error('timeout'));
			else if (problem === 'invalid')
				fetcher.mockResolvedValueOnce(Response.json({ ...tokenPay, orderId: 'other' }));
			else fetcher.mockResolvedValueOnce(new Response(null, { status: 400 }));
			await expect(provider.selectMethod(order.orderToken, token.methodId)).rejects.toThrow();
			expect(await provider.status(order.orderToken)).toEqual(pay);
			await expect(provider.status(order.orderToken)).rejects.toThrow('METHOD_MISMATCH');
			expect(onState.mock.calls.map(([view]) => view)).toEqual([choose, pay, pay]);
		},
	);
	it('never accepts a refused switch on a later status call', async () => {
		const { provider, fetcher } = client(choose, pay, tokenPay, pay);
		await provider.create('book');
		await provider.selectMethod(order.orderToken, bitcoin.methodId);
		fetcher.mockResolvedValueOnce(new Response(null, { status: 403 }));
		await expect(provider.selectMethod(order.orderToken, token.methodId)).rejects.toThrow();
		await expect(provider.status(order.orderToken)).rejects.toThrow('METHOD_MISMATCH');
		expect(await provider.status(order.orderToken)).toEqual(pay);
	});
	it('reports the server price to the payment manager and stays in the same checkout', async () => {
		const { provider, fetcher, onState, requests } = client(
			{ ...choose, checkoutLink: 'https://example.test/pay', secret: 'private' },
			pay,
			checking,
			settled,
		);
		const manager = createPaymentManager({ providers: [provider] });
		const onPending = vi.fn();
		const onSuccess = vi.fn();
		manager.onPending(onPending);
		manager.onSuccess(onSuccess);
		await manager.initiate({ ...options, providerId: 'btcpayserver' });
		expect(onPending).toHaveBeenCalledWith({
			status: 'pending',
			provider: 'btcpayserver',
			paymentId: order.orderId,
			amount: 24,
			currency: 'USD',
			metadata: { exactAmount: '24.00' },
			timestamp: expect.any(Number),
		});
		expect(await provider.selectMethod(order.orderToken, bitcoin.methodId)).toEqual(pay);
		expect(await provider.status(order.orderToken)).toEqual(checking);
		expect(await provider.status(order.orderToken)).toEqual(settled);
		expect(onSuccess).not.toHaveBeenCalled();
		expect(onState.mock.calls.map(([state]) => state)).toEqual([choose, pay, checking, settled]);
		expect(requests()).toEqual([
			{ version: 1, action: 'create', productId: 'book', retryKey },
			{ version: 1, action: 'select', orderToken: order.orderToken, methodId: bitcoin.methodId },
			{ version: 1, action: 'status', orderToken: order.orderToken },
			{ version: 1, action: 'status', orderToken: order.orderToken },
		]);
		for (const [url, init] of fetcher.mock.calls) {
			expect(url).toBe(checkoutEndpoint);
			expect(init).toMatchObject({
				method: 'POST',
				redirect: 'error',
				referrerPolicy: 'no-referrer',
				cache: 'no-store',
				headers: { 'Content-Type': 'application/json' },
			});
		}
	});

	it('keeps the selected payment route and retry key stable across ambiguous create errors', async () => {
		const { config, fetcher, requests } = client(choose, checking);
		const provider = createBTCPayServerProvider({ ...config, routeId: 'route_2' });
		fetcher.mockRejectedValueOnce(new Error('sensitive'));
		await expect(provider.create('book')).rejects.toThrow('CHECKOUT_UNAVAILABLE');
		await expect(provider.status('unrelated_token')).rejects.toThrow('ORDER_MISMATCH');
		await expect(provider.create('other')).rejects.toThrow('ORDER_MISMATCH');
		expect(await provider.create('book')).toEqual(choose);
		expect(await provider.create('book')).toEqual(checking);
		const create = {
			version: 1,
			action: 'create',
			productId: 'book',
			retryKey,
			routeId: 'route_2',
		};
		expect(requests()).toEqual([
			create,
			create,
			{ version: 1, action: 'status', orderToken: order.orderToken },
		]);
	});

	it('does not attach a different product during recovery', async () => {
		const { provider } = client(choose);
		const recovering = provider.status(order.orderToken);
		await expect(provider.create('other')).rejects.toThrow('CHECKOUT_BUSY');
		expect(await recovering).toEqual(choose);
		await expect(provider.create('other')).rejects.toThrow('ORDER_MISMATCH');
	});

	it('resumes a saved order and allows switching between offered methods before payment', async () => {
		const { provider } = client(choose, pay, tokenPay);
		await provider.status(order.orderToken);
		await provider.selectMethod(order.orderToken, bitcoin.methodId);
		expect(await provider.selectMethod(order.orderToken, token.methodId)).toEqual(tokenPay);
		await expect(provider.create('book')).rejects.toThrow('ORDER_MISMATCH');
	});

	it.each([
		{
			field: 'destination',
			original: pay,
			change: { destination: 'bcrt1qother', uri: 'bitcoin:bcrt1qother?amount=0.00000001' },
		},
		{
			field: 'amount',
			original: pay,
			change: { amount: '0.00000002', uri: 'bitcoin:bcrt1qtestaddress?amount=0.00000002' },
		},
		{ field: 'wallet link', original: pay, change: { uri: undefined } },
		{ field: 'memo', original: tokenPay, change: { memo: 'other_ref' } },
		{ field: 'expiry', original: pay, change: { expiresAt: instructions.expiresAt + 1 } },
	])('keeps the first $field on refresh and after switching back', async ({ original, change }) => {
		const other = original.instructions.methodId === bitcoin.methodId ? tokenPay : pay;
		const altered = { ...original, instructions: { ...original.instructions, ...change } };
		const { provider, onState } = client(
			choose,
			original,
			altered,
			original,
			other,
			altered,
			original,
		);
		const select = () => provider.selectMethod(order.orderToken, original.instructions.methodId);
		await provider.create('book');
		expect(await select()).toEqual(original);
		await expect(provider.status(order.orderToken)).rejects.toThrow('QUOTE_CHANGED');
		expect(await provider.status(order.orderToken)).toEqual(original);
		await provider.selectMethod(order.orderToken, other.instructions.methodId);
		await expect(select()).rejects.toThrow('QUOTE_CHANGED');
		expect(await select()).toEqual(original);
		expect(onState.mock.calls.map(([view]) => view)).toEqual([
			choose,
			original,
			original,
			other,
			original,
		]);
	});

	it('checks the original quote when a switch back loses its response', async () => {
		const altered = {
			...pay,
			instructions: { ...instructions, expiresAt: instructions.expiresAt + 1000 },
		};
		const { provider, onState, fetcher } = client(choose, pay, tokenPay, altered, pay);
		await provider.create('book');
		await provider.selectMethod(order.orderToken, bitcoin.methodId);
		await provider.selectMethod(order.orderToken, token.methodId);
		fetcher.mockRejectedValueOnce(new Error('lost'));
		await expect(provider.selectMethod(order.orderToken, bitcoin.methodId)).rejects.toThrow(
			'CHECKOUT_UNAVAILABLE',
		);
		await expect(provider.status(order.orderToken)).rejects.toThrow('QUOTE_CHANGED');
		expect(await provider.status(order.orderToken)).toEqual(pay);
		expect(onState.mock.calls.map(([view]) => view)).toEqual([choose, pay, tokenPay, pay]);
	});

	it('protects restored instructions from changes by the renderer or the caller', async () => {
		const { provider, onState } = client(pay, pay);
		onState.mockImplementationOnce((view) => {
			if (view.state === 'instructions') view.instructions.destination = 'edited';
		});
		const resumed = await provider.status(order.orderToken);
		if (resumed.state !== 'instructions') throw new Error('Expected wallet instructions');
		resumed.instructions.amount = '1';
		expect(await provider.status(order.orderToken)).toEqual(pay);
	});

	it('shows review after settlement and keeps it in place on every later refresh', async () => {
		const review = { ...order, state: 'review' };
		const { provider, onState } = client(settled, review, settled, checking, choose, pay, review);
		const refresh = () => provider.status(order.orderToken);
		expect(await refresh()).toEqual(settled);
		expect(await refresh()).toEqual(review);
		for (let i = 0; i < 4; i++) await expect(refresh()).rejects.toThrow('STATE_REGRESSION');
		expect(await refresh()).toEqual(review);
		expect(onState.mock.calls.map(([view]) => view.state)).toEqual(['settled', 'review', 'review']);
	});

	it('does not let the UI change the bound order or add methods', async () => {
		const { provider, fetcher } = client(choose);
		const state = await provider.create('book');
		if (state.state !== 'choose') throw new Error('Expected methods');
		state.orderToken = 'other_order';
		state.methods[0].methodId = 'OTHER';
		await expect(provider.status('other_order')).rejects.toThrow('ORDER_MISMATCH');
		await expect(provider.selectMethod(order.orderToken, 'OTHER')).rejects.toThrow(
			'METHOD_UNAVAILABLE',
		);
		expect(fetcher).toHaveBeenCalledOnce();
	});

	it('declines overlapping updates and refuses to reopen a settled order', async () => {
		const { provider, fetcher, onState } = client(choose, settled, pay);
		await provider.create('book');
		const update = provider.status(order.orderToken);
		await expect(provider.selectMethod(order.orderToken, bitcoin.methodId)).rejects.toThrow(
			'CHECKOUT_BUSY',
		);
		expect(await update).toEqual(settled);
		await expect(provider.selectMethod(order.orderToken, bitcoin.methodId)).rejects.toThrow(
			'METHOD_UNAVAILABLE',
		);
		await expect(provider.status(order.orderToken)).rejects.toThrow('STATE_REGRESSION');
		expect(fetcher).toHaveBeenCalledTimes(3);
		expect(onState).toHaveBeenCalledTimes(2);
	});

	it.each(['checking', 'review', 'expired'])(
		'keeps payment options closed during %s',
		async (state) => {
			const { provider, onState } = client(choose, { ...order, state }, choose);
			await provider.create('book');
			await provider.status(order.orderToken);
			await expect(provider.selectMethod(order.orderToken, bitcoin.methodId)).rejects.toThrow(
				'METHOD_UNAVAILABLE',
			);
			await expect(provider.status(order.orderToken)).rejects.toThrow('STATE_REGRESSION');
			expect(onState).toHaveBeenCalledTimes(2);
		},
	);

	it.each([{ orderId: 'other' }, { orderToken: 'other' }, { currency: 'JPY' }, { amount: '12' }])(
		'rejects a changed invoice binding %j',
		async (change) => {
			const { provider, onState } = client(choose, { ...settled, ...change });
			await provider.create('book');
			await expect(provider.status(order.orderToken)).rejects.toThrow('ORDER_MISMATCH');
			expect(onState).toHaveBeenCalledOnce();
		},
	);

	it.each([
		{ methodId: 'OTHER' },
		{ currency: 'LTC' },
		{ network: 'Lightning' },
		{ assetId: 'new_contract' },
	])('rejects a substituted method %j', async (change) => {
		const { provider, onState } = client(choose, {
			...pay,
			instructions: { ...instructions, uri: undefined, ...change },
		});
		await provider.create('book');
		await expect(provider.selectMethod(order.orderToken, bitcoin.methodId)).rejects.toThrow(
			'METHOD_MISMATCH',
		);
		expect(onState).toHaveBeenCalledOnce();
	});

	it('resumes the selected method after a lost selection response', async () => {
		const { provider, fetcher } = client(choose, pay);
		await provider.create('book');
		fetcher.mockRejectedValueOnce(new Error('lost'));
		await expect(provider.selectMethod(order.orderToken, bitcoin.methodId)).rejects.toThrow(
			'CHECKOUT_UNAVAILABLE',
		);
		expect(await provider.status(order.orderToken)).toEqual(pay);
	});

	it('validates the order token even on the first read', async () => {
		const { provider, onState } = client(settled);
		await expect(provider.status('different')).rejects.toThrow('ORDER_MISMATCH');
		expect(onState).not.toHaveBeenCalled();
	});

	it.each([
		{ version: 2 },
		{ amount: 24 },
		{ state: 'unknown' },
		{ orderToken: '' },
		{ methods: [bitcoin, bitcoin] },
	])('rejects a malformed checkout %j', async (change) => {
		const { provider, onState } = client({ ...choose, ...change });
		await expect(provider.create('book')).rejects.toThrow();
		expect(onState).not.toHaveBeenCalled();
	});

	it.each([
		{ expiresAt: 0 },
		{ uri: 'https://example.test' },
		{ amount: '0.1' },
		{ destination: 'mismatch' },
	])('rejects an invalid or expired wallet quote %j', async (change) => {
		const { provider, onState } = client(choose, {
			...pay,
			instructions: { ...instructions, ...change },
		});
		await provider.create('book');
		await expect(provider.selectMethod(order.orderToken, bitcoin.methodId)).rejects.toThrow();
		expect(onState).toHaveBeenCalledOnce();
	});

	it('requires an explicit renderer before starting a checkout', () => {
		const { config, fetcher } = client();
		const missingRenderer = {
			...config,
			onState: undefined,
		} as unknown as BTCPayServerProviderConfig;
		expect(() => createBTCPayServerProvider(missingRenderer)).toThrow('MISSING_RENDERER');
		expect(fetcher).not.toHaveBeenCalled();
	});

	it.each([
		'',
		'//other.test',
		'/\\other.test',
		'javascript:alert(1)',
		'http://shop.test',
		'https://user:secret@shop.test',
	])('refuses unsafe endpoints (%s)', (checkoutEndpoint) => {
		const { config } = client();
		expect(() => createBTCPayServerProvider({ ...config, checkoutEndpoint })).toThrow();
	});

	it('validates input identifiers before sending requests', async () => {
		const { provider, config, fetcher } = client();
		expect(() => createBTCPayServerProvider({ ...config, routeId: '../other' })).toThrow();
		expect(() => createBTCPayServerProvider({ ...config, retryKey: '' })).toThrow();
		await expect(provider.create('')).rejects.toThrow();
		await expect(provider.status('x'.repeat(129))).rejects.toThrow();
		await expect(provider.selectMethod('order', 'BTC/CHAIN')).rejects.toThrow();
		expect(fetcher).not.toHaveBeenCalled();
	});

	it.each([new Response('sensitive', { status: 400 }), new Response('sensitive')])(
		'reports transport errors without exposing response bodies',
		async (response) => {
			const { provider, fetcher, onState } = client();
			fetcher.mockResolvedValueOnce(response);
			const callbacks = { onError: vi.fn(), onSuccess: vi.fn(), onPending: vi.fn() };
			await provider.initiate(options, callbacks);
			expect(callbacks.onError).toHaveBeenCalledWith(
				new Error('coin-moebius/btcpayserver: CHECKOUT_UNAVAILABLE'),
			);
			expect(callbacks.onSuccess).not.toHaveBeenCalled();
			expect(callbacks.onPending).not.toHaveBeenCalled();
			expect(onState).not.toHaveBeenCalled();
		},
	);
});
