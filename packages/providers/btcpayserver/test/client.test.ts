import { afterEach, describe, expect, it, vi } from 'vitest';
import { createPaymentManager } from '@aquarian-metals/coin-moebius-core';
import { createBTCPayServerProvider, paymentFrameUrl } from '../src/index.js';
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
const link = 'https://pay.example.test/i/invoice123';
const expiresAt = Date.now() + 600_000;
const choose = { ...order, state: 'choose', methods: [bitcoin, token] } as const;
const payFor = (methodId: string, patch: Record<string, unknown> = {}) => ({
	...order,
	state: 'pay',
	payment: { methodId, url: link, expiresAt, ...patch },
});
const pay = payFor(bitcoin.methodId);
const tokenPay = payFor(token.methodId);
const checking = { ...order, state: 'checking' };
const settled = { ...order, state: 'settled' };
const review = { ...order, state: 'review' };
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

afterEach(() => {
	vi.unstubAllGlobals();
});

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
	it.each([settled, { ...order, state: 'expired' }])(
		'does not report a pending payment when the order is already $state',
		async (finished) => {
			const { provider, onState } = client(finished);
			const callbacks = { onError: vi.fn(), onSuccess: vi.fn(), onPending: vi.fn() };
			await provider.initiate(options, callbacks);
			expect(callbacks.onPending).not.toHaveBeenCalled();
			expect(callbacks.onError).not.toHaveBeenCalled();
			expect(onState).toHaveBeenCalledWith(finished);
		},
	);
	it('wraps a renderer failure that is not an Error', async () => {
		const { provider, onState } = client(choose);
		onState.mockImplementationOnce(() => {
			const failure: unknown = 'renderer failed';
			throw failure;
		});
		const callbacks = { onError: vi.fn(), onSuccess: vi.fn(), onPending: vi.fn() };
		await provider.initiate(options, callbacks);
		expect(callbacks.onError).toHaveBeenCalledWith(
			new Error('coin-moebius/btcpayserver: CHECKOUT_FAILED'),
		);
	});
	it.each(['refused', 'invalid', 'uncertain'])(
		'keeps the previous payment after a %s switch',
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
		const { provider, requests } = client(choose, pay, tokenPay);
		await provider.status(order.orderToken);
		expect(await provider.selectMethod(order.orderToken, bitcoin.methodId)).toEqual(pay);
		expect(await provider.selectMethod(order.orderToken, token.methodId)).toEqual(tokenPay);
		await expect(provider.create('book')).rejects.toThrow('ORDER_MISMATCH');
		expect(requests().map((request) => request.methodId)).toEqual([
			undefined,
			bitcoin.methodId,
			token.methodId,
		]);
	});

	it('resumes straight into a pay state and keeps the choice closed until a list arrives', async () => {
		const { provider } = client(pay, choose);
		expect(await provider.status(order.orderToken)).toEqual(pay);
		await expect(provider.selectMethod(order.orderToken, bitcoin.methodId)).rejects.toThrow(
			'METHOD_UNAVAILABLE',
		);
		expect(await provider.status(order.orderToken)).toEqual(choose);
	});

	it('refuses a pay state nobody asked for once the method list was shown', async () => {
		const { provider, onState } = client(choose, pay);
		await provider.create('book');
		await expect(provider.status(order.orderToken)).rejects.toThrow('METHOD_MISMATCH');
		expect(onState).toHaveBeenCalledOnce();
	});

	it.each([
		{ field: 'host', url: 'https://other.example.test/i/invoice123' },
		{ field: 'invoice', url: 'https://pay.example.test/i/invoice999' },
		{ field: 'scheme', url: 'http://127.0.0.1/i/invoice123' },
	])('keeps the first pay link when the $field changes on refresh', async ({ url }) => {
		const altered = payFor(bitcoin.methodId, { url });
		const { provider, onState } = client(choose, pay, altered, pay);
		await provider.create('book');
		expect(await provider.selectMethod(order.orderToken, bitcoin.methodId)).toEqual(pay);
		await expect(provider.status(order.orderToken)).rejects.toThrow('CHECKOUT_LINK_CHANGED');
		expect(await provider.status(order.orderToken)).toEqual(pay);
		expect(onState.mock.calls.map(([view]) => view)).toEqual([choose, pay, pay]);
	});

	it('keeps the first pay link when a switch returns another link', async () => {
		const altered = payFor(token.methodId, { url: 'https://pay.example.test/i/invoice999' });
		const { provider, onState } = client(choose, pay, altered, tokenPay);
		await provider.create('book');
		await provider.selectMethod(order.orderToken, bitcoin.methodId);
		await expect(provider.selectMethod(order.orderToken, token.methodId)).rejects.toThrow(
			'CHECKOUT_LINK_CHANGED',
		);
		expect(await provider.selectMethod(order.orderToken, token.methodId)).toEqual(tokenPay);
		expect(onState.mock.calls.map(([view]) => view)).toEqual([choose, pay, tokenPay]);
	});

	it('protects restored payment details from changes by the renderer or the caller', async () => {
		const { provider, onState } = client(pay, pay);
		onState.mockImplementationOnce((view) => {
			if (view.state === 'pay') view.payment.url = 'https://edited.example.test/i/x';
		});
		const resumed = await provider.status(order.orderToken);
		if (resumed.state !== 'pay') throw new Error('Expected pay state');
		resumed.payment.methodId = 'EDITED';
		expect(await provider.status(order.orderToken)).toEqual(pay);
	});

	it('shows review after settlement and keeps it in place on every later refresh', async () => {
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

	it('rejects a pay state for a different method than the one selected', async () => {
		const { provider, onState } = client(choose, tokenPay);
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
		{ version: undefined },
		{ amount: 24 },
		{ state: 'unknown' },
		{ orderToken: '' },
		{ methods: [bitcoin, bitcoin] },
	])('rejects a malformed checkout %j', async (change) => {
		const { provider, onState } = client({ ...choose, ...change });
		await expect(provider.create('book')).rejects.toThrow();
		expect(onState).not.toHaveBeenCalled();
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
		'https://shop.test/path#frag',
	])('refuses unsafe endpoints (%s)', (checkoutEndpoint) => {
		const { config } = client();
		expect(() => createBTCPayServerProvider({ ...config, checkoutEndpoint })).toThrow(
			'INVALID_ENDPOINT',
		);
	});

	it('refuses an endpoint that is not a string', () => {
		const { config } = client();
		const endpoint = 5 as unknown as string;
		expect(() => createBTCPayServerProvider({ ...config, checkoutEndpoint: endpoint })).toThrow(
			'INVALID_ENDPOINT',
		);
	});

	it.each(['https://shop.test/api/checkout', 'http://127.0.0.1:8787/api', 'http://localhost/api'])(
		'accepts the endpoint %s',
		async (endpoint) => {
			const { config, fetcher } = client(choose);
			const provider = createBTCPayServerProvider({ ...config, checkoutEndpoint: endpoint });
			await provider.create('book');
			expect(fetcher.mock.calls[0][0]).toBe(new URL(endpoint).href);
		},
	);

	it('resolves a relative endpoint against the page origin when there is one', async () => {
		vi.stubGlobal('location', { origin: 'https://shop.test' });
		const { config, fetcher } = client(choose);
		const provider = createBTCPayServerProvider(config);
		await provider.create('book');
		expect(fetcher.mock.calls[0][0]).toBe('https://shop.test/api/checkout/btcpayserver');
	});

	it('uses the global fetch when no fetcher is given', async () => {
		const spy = vi.fn(async () => Response.json(choose));
		vi.stubGlobal('fetch', spy);
		const provider = createBTCPayServerProvider({ checkoutEndpoint, retryKey, onState: vi.fn() });
		expect(await provider.create('book')).toEqual(choose);
		expect(spy).toHaveBeenCalledOnce();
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

describe('BTCPay pay link and checkout contract', () => {
	const valid = { methodId: 'BTC-CHAIN', url: link, expiresAt: 1_800_000_000_000 };

	async function chosen(payment: unknown) {
		const { provider, onState, fetcher } = client(choose, { ...order, state: 'pay', payment });
		await provider.create('book');
		return {
			onState,
			fetcher,
			select: () => provider.selectMethod(order.orderToken, bitcoin.methodId),
		};
	}

	async function refusedBy(payment: unknown, code: string) {
		const { select, onState } = await chosen(payment);
		await expect(select()).rejects.toThrow(code);
		expect(onState).toHaveBeenCalledTimes(1);
	}

	it('keeps only the method, link and expiry of a valid pay link', async () => {
		const { select, onState } = await chosen({ ...valid, secret: 'x' });
		expect(await select()).toEqual({ ...order, state: 'pay', payment: valid });
		expect(onState).toHaveBeenLastCalledWith({ ...order, state: 'pay', payment: valid });
		const loopback = { ...valid, url: 'http://127.0.0.1:8080/i/invoice_1-A' };
		const local = await chosen(loopback);
		expect(await local.select()).toMatchObject({ payment: loopback });
	});

	it.each([
		['a non-loopback http scheme', 'http://pay.example.test/i/invoice123'],
		['localhost over http', 'http://localhost/i/invoice123'],
		['an IPv6 loopback over http', 'http://[::1]/i/invoice123'],
		['another scheme', 'ftp://pay.example.test/i/invoice123'],
		['a script scheme', 'javascript:alert(1)'],
		['a query string', link + '?view=modal'],
		['an empty query string', link + '?'],
		['an empty hash', link + '#'],
		['a hash', link + '#top'],
		['a username', 'https://user@pay.example.test/i/invoice123'],
		['a password', 'https://user:pw@pay.example.test/i/invoice123'],
		['the wrong path', 'https://pay.example.test/pay/invoice123'],
		['no invoice id', 'https://pay.example.test/i/'],
		['a nested path', 'https://pay.example.test/i/invoice123/extra'],
		['a trailing slash', link + '/'],
		['an invalid invoice id', 'https://pay.example.test/i/invoice%20123'],
		['an uppercase host that normalizes', 'HTTPS://PAY.example.test/i/invoice123'],
		['text that is not a URL', 'not a url'],
		['a number', 123],
		['an over-long link', 'https://pay.example.test/i/' + 'a'.repeat(600)],
	])('rejects a pay link with %s', async (_name, url) => {
		await refusedBy({ ...valid, url }, 'INVALID_CHECKOUT_LINK');
		expect(() => paymentFrameUrl({ ...valid, url } as never)).toThrow('INVALID_CHECKOUT_LINK');
	});

	it.each([0, -5, 1.5, '1800000000000', Number.NaN, Number.MAX_SAFE_INTEGER + 1, null, undefined])(
		'rejects the expiry %s',
		async (value) => {
			await refusedBy({ ...valid, expiresAt: value }, 'INVALID_EXPIRY');
			expect(() => paymentFrameUrl({ ...valid, expiresAt: value } as never)).toThrow(
				'INVALID_EXPIRY',
			);
		},
	);

	it('rejects a bad method id and a payment that is not an object', async () => {
		await refusedBy({ ...valid, methodId: 'a b' }, 'INVALID_ID');
		await refusedBy(null, 'INVALID_RESPONSE');
		await refusedBy([valid], 'INVALID_RESPONSE');
		expect(() => paymentFrameUrl({ ...valid, methodId: 'a b' })).toThrow('INVALID_ID');
		expect(() => paymentFrameUrl(null as never)).toThrow('INVALID_RESPONSE');
		expect(() => paymentFrameUrl([valid] as never)).toThrow('INVALID_RESPONSE');
	});

	it('builds the modal frame address from the link and the method', () => {
		expect(paymentFrameUrl({ ...valid, methodId: 'BTC-CHAIN' })).toBe(
			'https://pay.example.test/i/invoice123?view=modal&paymentMethodId=BTC-CHAIN',
		);
		expect(paymentFrameUrl({ ...valid, methodId: 'USDC_Plugin-2' })).toBe(
			'https://pay.example.test/i/invoice123?view=modal&paymentMethodId=USDC_Plugin-2',
		);
		expect(paymentFrameUrl({ ...valid, url: 'http://127.0.0.1:9/i/x' })).toBe(
			'http://127.0.0.1:9/i/x?view=modal&paymentMethodId=BTC-CHAIN',
		);
	});

	it('refuses to build a frame address from an unsafe link', () => {
		expect(() => paymentFrameUrl({ ...valid, url: 'http://evil.example.test/i/x' })).toThrow(
			'INVALID_CHECKOUT_LINK',
		);
		expect(() => paymentFrameUrl({ ...valid, url: link + '?x=1' })).toThrow(
			'INVALID_CHECKOUT_LINK',
		);
	});

	it('parses every state and drops unknown fields', async () => {
		const offered = client({ ...choose, extra: 1 }, { ...pay, extra: 1 });
		expect(await offered.provider.create('book')).toEqual(choose);
		expect(await offered.provider.selectMethod(order.orderToken, bitcoin.methodId)).toEqual(pay);
		expect(offered.onState.mock.calls.map(([view]) => view)).toEqual([choose, pay]);
		for (const state of ['checking', 'review', 'expired', 'settled']) {
			const { provider } = client({ ...order, state, extra: 1 });
			expect(await provider.create('book')).toEqual({ ...order, state });
		}
	});

	it.each([
		['a method list that is empty', { ...choose, methods: [] }, 'INVALID_METHODS'],
		['methods that are not a list', { ...choose, methods: 'BTC' }, 'INVALID_METHODS'],
		[
			'more than 100 methods',
			{
				...choose,
				methods: Array.from({ length: 101 }, (_, i) => ({ ...bitcoin, methodId: 'M' + i })),
			},
			'INVALID_METHODS',
		],
		[
			'methods that differ only by case',
			{ ...choose, methods: [bitcoin, { ...bitcoin, methodId: 'btc-chain' }] },
			'DUPLICATE_METHOD',
		],
		[
			'a bad network name',
			{ ...choose, methods: [{ ...bitcoin, network: '!bad' }] },
			'INVALID_NETWORK',
		],
		[
			'a bad asset id',
			{ ...choose, methods: [{ ...bitcoin, assetId: 'bad asset' }] },
			'INVALID_ASSET',
		],
		[
			'a bad currency',
			{ ...choose, methods: [{ ...bitcoin, currency: '$$' }] },
			'INVALID_CURRENCY',
		],
		['a missing pay link', { ...pay, payment: undefined }, 'INVALID_RESPONSE'],
		['an unknown state', { ...order, state: 'instructions' }, 'INVALID_STATE'],
		['another version', { ...choose, version: 2 }, 'UNSUPPORTED_VERSION'],
		['a zero amount', { ...choose, amount: '0' }, 'INVALID_AMOUNT'],
		['a non-object', 'text', 'INVALID_RESPONSE'],
	])('rejects %s', async (_name, value, code) => {
		const { provider, onState } = client(value);
		await expect(provider.create('book')).rejects.toThrow(code);
		expect(onState).not.toHaveBeenCalled();
	});

	it('accepts a method with an asset id', async () => {
		const { provider } = client(choose);
		expect(await provider.create('book')).toMatchObject({ methods: [bitcoin, token] });
	});

	it.each([
		['more than thirty decimals', '0.0000000000000000000000000000001'],
		['a negative number', '-1'],
		['an exponent', '1e3'],
		['a leading zero', '01'],
		['more than twenty-nine whole digits', '1' + '0'.repeat(29)],
		['a number instead of text', 24],
	])('rejects an amount with %s', async (_name, amount) => {
		const { provider } = client({ ...choose, amount });
		await expect(provider.create('book')).rejects.toThrow('INVALID_AMOUNT');
	});

	it('accepts the smallest amount with thirty decimals', async () => {
		const amount = '0.000000000000000000000000000001';
		const { provider } = client({ ...choose, amount });
		expect(await provider.create('book')).toMatchObject({ amount });
	});
});
