import { createHmac } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
	createBTCPayServer,
	createBTCPayServerVerifier,
	type BTCPayOrder,
	type BTCPayRoute,
	type BTCPayServerConfig,
} from '../src/server.js';

const now = Math.floor(Date.now() / 1000);
const terms = {
	orderId: 'purchase',
	orderToken: 'privateBuyerToken',
	amount: '24.00',
	currency: 'USD',
};
const storeId = 'store1';
const webhookId = 'hook1';
const webhookSecret = 'test-only-signature-key';
const base = 'https://payments.example.test';
const invoices = base + '/api/v1/stores/store1/invoices';
const paymentId = 'invoice123';
const payUrl = base + '/i/' + paymentId;
const scope = JSON.stringify([base, storeId, 'one', 'v1', 'test']);
const btcRoute: BTCPayRoute = { methodId: 'BTC-CHAIN', network: 'regtest' };
const ltcRoute: BTCPayRoute = { methodId: 'LTC-CHAIN', network: 'regtest' };
const event = {
	webhookId,
	storeId,
	deliveryId: 'attempt1',
	originalDeliveryId: 'attempt1',
	invoiceId: paymentId,
	type: 'InvoiceSettled',
	timestamp: now,
	metadata: { orderId: terms.orderId },
};

function sign(body: string | Uint8Array) {
	return {
		'BTCPay-Sig': 'sha256=' + createHmac('sha256', webhookSecret).update(body).digest('hex'),
	};
}

function method(paymentMethodId: string, currency: unknown, amount: string) {
	return {
		paymentMethodId,
		currency,
		amount,
		due: amount,
		paymentMethodPaid: '0' as string | undefined,
		totalPaid: '0',
		activated: true,
		destination: 'private-destination',
		additionalData: { unexpected: 'private-plugin-field' },
		payments: [] as Record<string, unknown>[],
	};
}

function fixture(overrides: Partial<BTCPayServerConfig> = {}) {
	const bitcoin = method('BTC-CHAIN', 'BTC', '0.00040000');
	const litecoin = method('LTC-CHAIN', 'LTC', '0.30000000');
	const unknown = method('PLUGIN-X', 'EXAMPLE', '1');
	const invoice = {
		id: paymentId,
		storeId,
		type: 'Standard',
		amount: '24',
		paidAmount: '0' as string | undefined,
		currency: 'USD',
		checkoutLink: payUrl as unknown,
		status: 'New',
		additionalStatus: 'None',
		archived: undefined as boolean | undefined,
		metadata: { orderId: terms.orderId },
		expirationTime: (now + 900) as unknown,
		paymentMethods: [bitcoin, litecoin, unknown] as unknown,
	};
	const all = [bitcoin, litecoin, unknown];
	let saved: BTCPayOrder | null = null;
	const orders = {
		load: vi.fn(async () => structuredClone(saved)),
		save: vi.fn(async (next: BTCPayOrder, expected: number | null) => {
			if ((saved?.revision ?? null) !== expected) return false;
			saved = structuredClone(next);
			return true;
		}),
	};
	const fetcher = vi.fn(async (url: RequestInfo | URL, opts?: RequestInit) => {
		if (typeof url === 'string' && url.endsWith('/activate')) {
			const id = /payment-methods\/(.+)\/activate$/.exec(url)?.[1];
			for (const entry of all) if (entry.paymentMethodId === id) entry.activated = true;
			return new Response(null);
		}
		if (typeof url === 'string' && url.includes('?orderId=')) return Response.json([invoice]);
		if (url === invoices && opts?.method === 'POST') return Response.json(invoice);
		if (url === invoices + '/' + paymentId + '?includePaymentMethods=true')
			return Response.json(invoice);
		return new Response(null, { status: 404 });
	});
	const config: BTCPayServerConfig = {
		serverUrl: base,
		mode: 'test',
		generation: 'v1',
		connectionId: 'one',
		apiKey: 'private-test-key',
		storeId,
		fetcher,
		routes: [btcRoute, ltcRoute],
		orders,
		...overrides,
	};
	const server = createBTCPayServer(config);
	const verifier = createBTCPayServerVerifier({ server, webhookId, webhookSecret });
	const notify = (patch: Record<string, unknown> = {}) => {
		const body = JSON.stringify({ ...event, ...patch });
		return verifier.verify(body, sign(body));
	};
	const select = (methodId = 'BTC-CHAIN') =>
		server.selectMethod(terms.orderId, terms.orderToken, methodId);
	const status = () => server.status(terms.orderId, terms.orderToken);
	function settle(target = bitcoin) {
		invoice.status = 'Settled';
		invoice.paidAmount = '24.0';
		target.paymentMethodPaid = target.amount;
		target.totalPaid = target.amount;
		target.due = '0';
		target.payments = [{ id: 'tx#' + target.paymentMethodId, value: target.amount }];
	}
	async function setup() {
		await server.create(terms);
		await select();
	}
	async function seed(patch: Partial<BTCPayOrder> = {}) {
		await orders.save({ ...terms, scope, revision: 0, ...patch }, null);
	}
	return {
		server,
		config,
		orders,
		verifier,
		fetcher,
		invoice,
		bitcoin,
		litecoin,
		unknown,
		notify,
		setup,
		settle,
		select,
		status,
		seed,
	};
}

type Fixture = ReturnType<typeof fixture>;

afterEach(() => {
	vi.useRealTimers();
});

describe('BTCPay server checkout', () => {
	it('creates one invoice for every route and lists the offered methods with the invoice currency', async () => {
		const { server, fetcher, orders } = fixture();
		const result = await server.create(terms);
		expect(result).toEqual({
			...terms,
			version: 2,
			state: 'choose',
			methods: [
				{ methodId: 'BTC-CHAIN', currency: 'BTC', network: 'regtest' },
				{ methodId: 'LTC-CHAIN', currency: 'LTC', network: 'regtest' },
			],
		});
		const [url, request] = fetcher.mock.calls[0];
		expect(url).toBe(invoices);
		expect(request).toMatchObject({
			method: 'POST',
			redirect: 'error',
			credentials: 'omit',
			headers: { Authorization: 'token private-test-key' },
		});
		expect(JSON.parse(typeof request?.body === 'string' ? request.body : 'null')).toEqual({
			amount: '24.00',
			currency: 'USD',
			metadata: { orderId: 'purchase' },
			checkout: {
				paymentMethods: ['BTC-CHAIN', 'LTC-CHAIN'],
				paymentTolerance: 0,
				redirectAutomatically: false,
			},
		});
		expect(await orders.load()).toMatchObject({
			scope,
			invoiceId: paymentId,
			expiresAt: (now + 900) * 1000,
			revision: 1,
		});
	});

	it('keeps an asset id on a route and uses the currency of the invoice row', async () => {
		const route = { methodId: 'USDC-PLUGIN', network: 'Solana', assetId: 'usdc_mint' };
		const { server, invoice, litecoin } = fixture({ routes: [route] });
		Object.assign(litecoin, { paymentMethodId: 'USDC-PLUGIN', currency: 'USDC' });
		invoice.paymentMethods = [litecoin];
		expect(await server.create(terms)).toMatchObject({
			state: 'choose',
			methods: [{ ...route, currency: 'USDC' }],
		});
	});

	it('uses a canonical currency and leaves confirmation count to the store', async () => {
		const { server, fetcher } = fixture();
		expect((await server.create({ ...terms, currency: 'usd' })).currency).toBe('USD');
		const body = fetcher.mock.calls[0][1]?.body;
		expect(JSON.parse(typeof body === 'string' ? body : 'null').checkout).not.toHaveProperty(
			'speedPolicy',
		);
	});

	it('selecting a method activates it if needed and returns the pay link', async () => {
		const { server, bitcoin, fetcher, select, status, orders } = fixture();
		bitcoin.activated = false;
		await server.create(terms);
		const response = await select();
		expect(response).toEqual({
			...terms,
			version: 2,
			state: 'pay',
			payment: { methodId: 'BTC-CHAIN', url: payUrl, expiresAt: (now + 900) * 1000 },
		});
		expect(JSON.stringify(response)).not.toMatch(
			/private-plugin|private-test-key|private-destination/,
		);
		expect(await orders.load()).toMatchObject({ methodId: 'BTC-CHAIN' });
		expect(await status()).toEqual(response);
		expect(
			fetcher.mock.calls.filter(([path]) => typeof path === 'string' && path.endsWith('activate')),
		).toEqual([
			[
				invoices + '/' + paymentId + '/payment-methods/BTC-CHAIN/activate',
				expect.objectContaining({ method: 'POST' }),
			],
		]);
	});

	it('does not activate a method that is already active and saves the choice once', async () => {
		const { setup, status, fetcher, orders } = fixture();
		await setup();
		const saves = orders.save.mock.calls.length;
		await status();
		await status();
		expect(orders.save.mock.calls.length).toBe(saves);
		expect(fetcher.mock.calls.some(([path]) => String(path as string).endsWith('activate'))).toBe(
			false,
		);
	});

	it('lets the buyer switch to another offered method before paying', async () => {
		const { setup, select, status, litecoin, bitcoin, fetcher, orders } = fixture();
		bitcoin.activated = false;
		litecoin.activated = false;
		await setup();
		const switched = await select('LTC-CHAIN');
		expect(switched).toMatchObject({
			state: 'pay',
			payment: { methodId: 'LTC-CHAIN', url: payUrl, expiresAt: (now + 900) * 1000 },
		});
		expect(await orders.load()).toMatchObject({ methodId: 'LTC-CHAIN' });
		expect(await status()).toEqual(switched);
		expect(await select('BTC-CHAIN')).toMatchObject({ payment: { methodId: 'BTC-CHAIN' } });
		const activated = fetcher.mock.calls
			.map(([path]) => String(path as string))
			.filter((path) => path.endsWith('activate'));
		expect(activated).toEqual([
			invoices + '/' + paymentId + '/payment-methods/BTC-CHAIN/activate',
			invoices + '/' + paymentId + '/payment-methods/LTC-CHAIN/activate',
		]);
	});

	it('builds the pay link from the server origin whatever path the invoice link has', async () => {
		const { setup, invoice, status } = fixture();
		invoice.checkoutLink = base + '/somewhere/else?x=1';
		await setup();
		expect(await status()).toMatchObject({ payment: { url: payUrl } });
		invoice.checkoutLink = undefined;
		expect(await status()).toMatchObject({ payment: { url: payUrl } });
	});

	it('refuses methods that were not offered, are missing from the invoice or have no usable currency', async () => {
		const { server, select, invoice, unknown, bitcoin, litecoin } = fixture({
			routes: [
				btcRoute,
				ltcRoute,
				{ methodId: 'NOCUR', network: 'x' },
				{ methodId: 'ODD', network: 'x' },
			],
		});
		const noCurrency = { ...unknown, paymentMethodId: 'NOCUR', currency: undefined };
		const oddCurrency = { ...unknown, paymentMethodId: 'ODD', currency: 'not a code' };
		invoice.paymentMethods = [bitcoin, noCurrency, oddCurrency, unknown];
		expect(await server.create(terms)).toMatchObject({
			state: 'choose',
			methods: [{ methodId: 'BTC-CHAIN', currency: 'BTC', network: 'regtest' }],
		});
		for (const id of ['PLUGIN-X', 'NOCUR', 'ODD', 'LTC-CHAIN', 'UNKNOWN'])
			await expect(select(id)).rejects.toThrow('METHOD_NOT_OFFERED');
		await expect(select('BTC/CHAIN')).rejects.toThrow('INVALID_ID');
		expect(litecoin.activated).toBe(true);
		expect(await select('BTC-CHAIN')).toMatchObject({ state: 'pay' });
	});

	it('stops offering a chosen method that is no longer active', async () => {
		const { setup, status, bitcoin } = fixture();
		await setup();
		bitcoin.activated = false;
		await expect(status()).rejects.toThrow('UNAVAILABLE_METHOD');
	});

	it('does not offer any method when the store lists none of the routes', async () => {
		const { invoice, unknown, server } = fixture();
		invoice.paymentMethods = [unknown];
		expect((await server.create(terms)).state).toBe('review');
		invoice.paymentMethods = [unknown, unknown];
		await expect(server.recover(terms.orderId)).rejects.toThrow('DUPLICATE_METHOD');
		invoice.paymentMethods = [unknown, { ...unknown, paymentMethodId: 'plugin-x' }];
		await expect(server.recover(terms.orderId)).rejects.toThrow('DUPLICATE_METHOD');
		invoice.paymentMethods = 'text';
		await expect(server.recover(terms.orderId)).rejects.toThrow('INVALID_LIST');
	});

	it.each([
		[[btcRoute, btcRoute], 'INVALID_ROUTE'],
		[[], 'INVALID_ROUTES'],
		[
			Array.from({ length: 101 }, (_, i) => ({ methodId: 'M' + i, network: 'x' })),
			'INVALID_ROUTES',
		],
		[[{ methodId: 'BTC', network: '!bad' }], 'INVALID_NETWORK'],
		[[{ methodId: 'BTC', network: 'x', assetId: 'bad asset' }], 'INVALID_ASSET'],
		[[{ methodId: 'BAD ID', network: 'x' }], 'INVALID_ID'],
	])('rejects the routes %j', (routes, code) => {
		expect(() => fixture({ routes })).toThrow(code);
	});

	it('requires a buyer token distinct from the public order ID before saving or sending', async () => {
		const { server, orders, fetcher } = fixture();
		await expect(server.create({ ...terms, orderToken: terms.orderId })).rejects.toThrow(
			'INVALID_ORDER_TOKEN',
		);
		expect(orders.save).not.toHaveBeenCalled();
		expect(fetcher).not.toHaveBeenCalled();
	});

	it.each(['24.00000000000000001', '9007199254740993', '0.000000000123456789012345678901'])(
		'rejects a lossy price %s before reserving an order',
		async (amount) => {
			const { server, orders, fetcher } = fixture();
			await expect(server.create({ ...terms, amount })).rejects.toThrow('PRICE_PRECISION_LOSS');
			expect(orders.save).not.toHaveBeenCalled();
			expect(fetcher).not.toHaveBeenCalled();
		},
	);

	it.each(['0', '-1', '1e1', '0.', ' 1', 'NaN', '1.0000000000000000000000000000001'])(
		'refuses nonpositive or malformed price %s before I/O',
		async (amount) => {
			const { server, fetcher } = fixture();
			await expect(server.create({ ...terms, amount })).rejects.toThrow('INVALID_AMOUNT');
			expect(fetcher).not.toHaveBeenCalled();
		},
	);

	it.each([400, 401, 403, 422])('keeps a refused invoice (%i) out of recovery', async (status) => {
		const { server, fetcher, config, orders } = fixture();
		fetcher.mockResolvedValueOnce(new Response('sensitive details', { status }));
		await expect(server.create(terms)).rejects.toThrow('CREATE_REFUSED');
		const restored = createBTCPayServer(config);
		await expect(restored.create(terms)).rejects.toThrow('CREATE_REFUSED');
		await expect(restored.recover(terms.orderId)).rejects.toThrow('CREATE_REFUSED');
		expect(await orders.load()).toMatchObject({ createRefused: true, observed: 'review' });
		expect(fetcher).toHaveBeenCalledOnce();
	});

	it('recovers a lost creation response without issuing a second POST', async () => {
		const { server, fetcher } = fixture();
		fetcher.mockRejectedValueOnce(new Error('lost reply'));
		expect((await server.create(terms)).state).toBe('choose');
		expect((await server.create(terms)).state).toBe('choose');
		expect(fetcher.mock.calls[1][0]).toBe(invoices + '?orderId=purchase&includeArchived=true');
		expect(fetcher.mock.calls.filter(([, o]) => o?.method === 'POST')).toHaveLength(1);
		await expect(server.create({ ...terms, amount: '1' })).rejects.toThrow('ORDER_MISMATCH');
		await expect(server.create({ ...terms, currency: 'EUR' })).rejects.toThrow('ORDER_MISMATCH');
		await expect(server.create({ ...terms, orderToken: 'otherToken' })).rejects.toThrow(
			'ORDER_MISMATCH',
		);
	});

	it('permits one atomic claim across competing requests and connection versions', async () => {
		const { server, fetcher, config, setup } = fixture();
		await Promise.allSettled([setup(), server.create(terms), server.create(terms)]);
		expect(fetcher.mock.calls.filter(([, o]) => o?.method === 'POST')).toHaveLength(1);
		expect((await server.recover(terms.orderId)).orderId).toBe(terms.orderId);
		for (const patch of [
			{ storeId: 'store2' },
			{ mode: 'live' as const },
			{ connectionId: 'other' },
			{ generation: 'v2' },
			{ serverUrl: 'https://second.example.test' },
		]) {
			const other = createBTCPayServer({ ...config, ...patch });
			await expect(other.create(terms)).rejects.toThrow('ORDER_MISMATCH');
			await expect(other.recheck(terms.orderId, paymentId)).rejects.toThrow('ORDER_MISMATCH');
		}
	});

	it('does not retry a missing or ambiguous invoice or disclose upstream failures', async () => {
		const { server, fetcher, invoice } = fixture();
		fetcher
			.mockRejectedValueOnce(new Error('private-test-key'))
			.mockResolvedValueOnce(Response.json([]));
		await expect(server.create(terms)).rejects.toThrow('CREATE_UNRESOLVED');
		fetcher.mockResolvedValueOnce(Response.json([invoice, invoice]));
		await expect(server.create(terms)).rejects.toThrow('CREATE_UNRESOLVED');
		fetcher.mockResolvedValueOnce(new Response('private-test-key', { status: 401 }));
		await expect(server.create(terms)).rejects.toThrow('UPSTREAM_REQUEST_FAILED');
		expect(fetcher.mock.calls.filter(([, o]) => o?.method === 'POST')).toHaveLength(1);
	});

	it('finds the invoice of an order saved before its invoice was bound', async () => {
		const { server, seed, orders, status, fetcher } = fixture();
		await seed();
		await expect(status()).rejects.toThrow('CREATE_UNRESOLVED');
		expect((await server.recover(terms.orderId)).state).toBe('choose');
		expect(await orders.load()).toMatchObject({ invoiceId: paymentId });
		expect(fetcher.mock.calls[0][0]).toBe(invoices + '?orderId=purchase&includeArchived=true');
	});

	it('shows review for an order held before any invoice exists', async () => {
		const { seed, status, fetcher, server } = fixture();
		await seed({ observed: 'review' });
		expect(await status()).toEqual({ ...terms, version: 2, state: 'review' });
		expect((await server.recover(terms.orderId)).state).toBe('review');
		expect(fetcher).not.toHaveBeenCalled();
	});

	it('reports a lost race when the order changes during a save', async () => {
		const { setup, orders, select } = fixture();
		await setup();
		orders.save.mockResolvedValueOnce(false);
		await expect(select('LTC-CHAIN')).rejects.toThrow('ORDER_CHANGED');
	});

	it.each([
		{ amount: '24.00000000000000001' },
		{ amount: '25' },
		{ type: 'TopUp' },
		{ storeId: 'wrong' },
		{ metadata: { orderId: 'other' } },
		{ currency: 'EUR' },
		{ id: 'bad id' },
		{ expirationTime: 'tomorrow' },
		{ expirationTime: 0 },
	])('refuses mismatched creation response %j', async (patch) => {
		const { invoice, server } = fixture();
		Object.assign(invoice, patch);
		await expect(server.create(terms)).rejects.toThrow();
	});

	it.each([
		'https://other.example.test/i/invoice123',
		'https://payments.example.test.evil.test/i/invoice123',
		'http://payments.example.test/i/invoice123',
		'https://payments.example.test@evil.test/i/invoice123',
		42,
	])('refuses an invoice whose checkoutLink is %s', async (checkoutLink) => {
		const { invoice, server, orders } = fixture();
		invoice.checkoutLink = checkoutLink;
		await expect(server.create(terms)).rejects.toThrow('WRONG_CHECKOUT_ORIGIN');
		expect((await orders.load())?.invoiceId).toBeUndefined();
	});

	it('refuses a later read whose invoice, price or expiry changed', async () => {
		const { setup, status, invoice } = fixture();
		await setup();
		invoice.expirationTime = now + 901;
		await expect(status()).rejects.toThrow('INVALID_EXPIRY');
		invoice.expirationTime = now + 900;
		invoice.amount = '25';
		await expect(status()).rejects.toThrow('INVOICE_MISMATCH');
		invoice.amount = '24';
		invoice.id = 'changed';
		await expect(status()).rejects.toThrow('INVOICE_MISMATCH');
	});

	it.each([
		'https://localhost',
		'http://payments.example.test',
		'https://127.0.0.1',
		'https://[::1]',
		'https://user@foo.example',
		'https://store.internal',
		'https://store.example:3000',
		'https://store.example/path',
		'https://store.example/../',
		'x',
	])('rejects unapproved origin %s', (serverUrl) => {
		expect(() => fixture({ serverUrl })).toThrow('INVALID_ORIGIN');
	});

	it('limits loopback transport to local test mode and accepts a trailing slash', () => {
		expect(() => fixture({ serverUrl: 'http://127.0.0.1:43128', mode: 'live' })).toThrow();
		expect(() => fixture({ serverUrl: 'http://127.0.0.1:43128' })).not.toThrow();
		expect(() => fixture({ serverUrl: base + '/' })).not.toThrow();
	});

	it('rejects a malformed api key and an unknown mode', () => {
		expect(() => fixture({ apiKey: 'has space' })).toThrow('INVALID_API_KEY');
		expect(() => fixture({ apiKey: '' })).toThrow('INVALID_API_KEY');
		expect(() => fixture({ mode: 'staging' as 'test' })).toThrow('INVALID_MODE');
	});

	it('rejects a bad buyer token, cross-invoice read, redirects and excessive responses', async () => {
		const { server, fetcher, status, invoice } = fixture();
		await server.create(terms);
		await expect(server.status(terms.orderId, 'wrong')).rejects.toThrow('ORDER_MISMATCH');
		await expect(server.status('missing', terms.orderToken)).rejects.toThrow('ORDER_MISMATCH');
		await expect(server.recheck(terms.orderId, 'other')).rejects.toThrow('INVOICE_MISMATCH');
		expect(fetcher).toHaveBeenCalledTimes(2);
		for (const response of [
			Response.redirect('https://other.example'),
			Response.json('x'.repeat(1048576)),
			new Response('<html>'),
			new Response('{', { headers: { 'content-type': 'application/json' } }),
		]) {
			fetcher.mockResolvedValueOnce(response);
			await expect(status()).rejects.toThrow('UPSTREAM_REQUEST_FAILED');
		}
		invoice.id = 'changed';
		await expect(status()).rejects.toThrow('INVOICE_MISMATCH');
	});

	it('gives up on a request that takes longer than fifteen seconds', async () => {
		const { setup, status, fetcher } = fixture();
		await setup();
		vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
		fetcher.mockImplementationOnce(
			(_url, opts) =>
				new Promise((_resolve, reject) => {
					opts?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
				}),
		);
		const outcome = expect(status()).rejects.toThrow('UPSTREAM_REQUEST_FAILED');
		await vi.advanceTimersByTimeAsync(15000);
		await outcome;
	});
});

describe('BTCPay transport behavior through the server', () => {
	async function readWith(response: Response) {
		const f = fixture();
		await f.setup();
		f.fetcher.mockResolvedValueOnce(response);
		return f;
	}

	it('sends reads and writes with the key, JSON headers and no redirects, cookies or cache', async () => {
		const { server, fetcher, status } = fixture();
		await server.create(terms);
		await status();
		const [[postUrl, post], [getUrl, get]] = [fetcher.mock.calls[0], fetcher.mock.calls[1]];
		expect(postUrl).toBe(invoices);
		expect(post).toMatchObject({
			method: 'POST',
			redirect: 'error',
			cache: 'no-store',
			credentials: 'omit',
			headers: {
				Authorization: 'token private-test-key',
				'Content-Type': 'application/json',
				Accept: 'application/json',
			},
		});
		expect(post?.signal).toBeInstanceOf(AbortSignal);
		expect(getUrl).toBe(invoices + '/' + paymentId + '?includePaymentMethods=true');
		expect(get).toMatchObject({
			method: 'GET',
			redirect: 'error',
			cache: 'no-store',
			credentials: 'omit',
			headers: { Authorization: 'token private-test-key' },
		});
		expect(get?.body).toBeUndefined();
	});

	it('treats an empty body as no data and requires JSON for a non-empty one', async () => {
		for (const empty of [new Response(null), new Response('')]) {
			const { status } = await readWith(empty);
			await expect(status()).rejects.toThrow('INVALID_RESPONSE');
		}
		for (const refused of [
			new Response('{}', { headers: { 'content-type': 'text/plain' } }),
			new Response('{}'),
			new Response(new Uint8Array([123, 125])),
			new Response('{}', { headers: { 'content-type': 'application/jsonx' } }),
		]) {
			const { status } = await readWith(refused);
			await expect(status()).rejects.toThrow('UPSTREAM_REQUEST_FAILED');
		}
	});

	it('reads a JSON body whose content type carries a charset', async () => {
		const { status, invoice, fetcher, setup } = fixture();
		await setup();
		fetcher.mockResolvedValueOnce(
			new Response(JSON.stringify(invoice), {
				headers: { 'content-type': 'Application/JSON; charset=utf-8' },
			}),
		);
		expect(await status()).toMatchObject({ state: 'pay', payment: { methodId: 'BTC-CHAIN' } });
	});

	it('refuses a body that is not valid UTF-8', async () => {
		const { status } = await readWith(
			new Response(new Uint8Array([0xff, 0xfe]), {
				headers: { 'content-type': 'application/json' },
			}),
		);
		await expect(status()).rejects.toThrow('UPSTREAM_REQUEST_FAILED');
	});

	it('uses the global fetch when no fetcher is given', async () => {
		const { invoice, config } = fixture();
		const spy = vi.fn(async () => Response.json(invoice));
		vi.stubGlobal('fetch', spy);
		try {
			const server = createBTCPayServer({ ...config, fetcher: undefined });
			expect(await server.create(terms)).toMatchObject({ state: 'choose' });
			expect(spy.mock.calls[0]).toEqual([invoices, expect.objectContaining({ method: 'POST' })]);
		} finally {
			vi.unstubAllGlobals();
		}
	});

	it('refuses a response that came from another address', async () => {
		const wrong = Response.json({});
		Object.defineProperty(wrong, 'url', { value: 'https://other.example.test/x' });
		const { status } = await readWith(wrong);
		await expect(status()).rejects.toThrow('UPSTREAM_REQUEST_FAILED');
	});

	it('refuses a response that was redirected', async () => {
		const redirected = Response.json({});
		Object.defineProperty(redirected, 'redirected', { value: true });
		const { status } = await readWith(redirected);
		await expect(status()).rejects.toThrow('UPSTREAM_REQUEST_FAILED');
	});

	it('treats a client error on invoice creation as a refusal and remembers it', async () => {
		const { server, fetcher, orders } = fixture();
		fetcher.mockResolvedValueOnce(new Response(null, { status: 422 }));
		await expect(server.create(terms)).rejects.toThrow('CREATE_REFUSED');
		expect(await orders.load()).toMatchObject({ createRefused: true, observed: 'review' });
		await expect(server.recover(terms.orderId)).rejects.toThrow('CREATE_REFUSED');
		expect(fetcher).toHaveBeenCalledTimes(1);
	});

	it('looks the invoice up again when creation fails with a server error', async () => {
		const { server, fetcher } = fixture();
		fetcher.mockResolvedValueOnce(new Response(null, { status: 500 }));
		expect(await server.create(terms)).toMatchObject({ state: 'choose' });
		expect(fetcher.mock.calls[1][0]).toBe(
			invoices + '?orderId=' + terms.orderId + '&includeArchived=true',
		);
	});

	it('treats a client or server error on a read as a failure, not a refusal', async () => {
		for (const status of [404, 422, 500]) {
			const f = await readWith(new Response(null, { status }));
			await expect(f.status()).rejects.toThrow('UPSTREAM_REQUEST_FAILED');
		}
	});
});

describe('BTCPay decimal amounts', () => {
	it('compares the invoice amount to the order amount by value', async () => {
		const { server, invoice, status } = fixture();
		await server.create(terms);
		invoice.amount = '24.000000';
		expect(await status()).toMatchObject({ state: 'choose' });
		invoice.amount = '24.01';
		await expect(status()).rejects.toThrow('INVOICE_MISMATCH');
		for (const amount of ['-1', '1e3', '0.', 24])
			await expect(
				(async () => {
					invoice.amount = amount as string;
					return status();
				})(),
			).rejects.toThrow('INVALID_AMOUNT');
	});

	it('keeps thirty decimals exact when matching the invoice', async () => {
		const smallest = '0.000000000000000000000000000001';
		const { server, invoice, status } = fixture();
		invoice.amount = smallest;
		expect(await server.create({ ...terms, amount: smallest })).toMatchObject({
			state: 'choose',
			amount: smallest,
		});
		invoice.amount = '0.000000000000000000000000000002';
		await expect(status()).rejects.toThrow('INVOICE_MISMATCH');
		invoice.amount = '0.0000000000000000000000000000010';
		await expect(status()).rejects.toThrow('INVALID_AMOUNT');
	});

	it.each([
		['24.00000', 'settled'],
		['24', 'settled'],
		['24.01', 'review'],
		['23.99', 'review'],
	])(
		'settles only when the paid amount %s equals the order amount by value',
		async (paid, state) => {
			const { setup, settle, invoice, status } = fixture();
			await setup();
			settle();
			invoice.paidAmount = paid;
			expect(await status()).toMatchObject({ state });
		},
	);

	it('refuses a paid amount that is not a decimal', async () => {
		const { setup, settle, invoice, status } = fixture();
		await setup();
		settle();
		invoice.paidAmount = '-1';
		await expect(status()).rejects.toThrow('INVALID_AMOUNT');
	});

	it('sends an order to review when a method shows funds or a method reports a bad amount', async () => {
		const first = fixture();
		await first.setup();
		first.bitcoin.paymentMethodPaid = '0.5';
		expect(await first.status()).toMatchObject({ state: 'review' });
		const second = fixture();
		await second.setup();
		second.litecoin.totalPaid = '0.1';
		expect(await second.status()).toMatchObject({ state: 'review' });
		const third = fixture();
		await third.setup();
		third.bitcoin.paymentMethodPaid = '-1';
		await expect(third.status()).rejects.toThrow('INVALID_AMOUNT');
	});
});

describe('BTCPay payment state', () => {
	async function ready() {
		const f = fixture();
		await f.setup();
		return f;
	}
	const cases: [string, (f: Fixture) => void, string][] = [
		['a processing invoice', (f) => (f.invoice.status = 'Processing'), 'checking'],
		['an expired invoice without funds', (f) => (f.invoice.status = 'Expired'), 'expired'],
		[
			'an expired invoice with a payment',
			(f) => {
				f.invoice.status = 'Expired';
				f.bitcoin.payments = [{ id: 'tx' }];
			},
			'review',
		],
		['an invalid invoice', (f) => (f.invoice.status = 'Invalid'), 'review'],
		['an unrecognized status', (f) => (f.invoice.status = 'Weird'), 'review'],
		['an archived invoice', (f) => (f.invoice.archived = true), 'review'],
		[
			'an in-time partial payment',
			(f) => {
				f.invoice.additionalStatus = 'PaidPartial';
				f.invoice.paidAmount = '12';
				f.bitcoin.payments = [{ id: 'tx' }];
			},
			'checking',
		],
		['a settled invoice', (f) => f.settle(), 'settled'],
		['a settled invoice paid on another method', (f) => f.settle(f.litecoin), 'settled'],
		[
			'a settled invoice that reports less than the price',
			(f) => {
				f.settle();
				f.invoice.paidAmount = '23.99';
			},
			'review',
		],
		[
			'a settled invoice that reports more than the price',
			(f) => {
				f.settle();
				f.invoice.paidAmount = '24.01';
			},
			'review',
		],
		[
			'a settled invoice with no funds seen',
			(f) => {
				f.invoice.status = 'Settled';
				f.invoice.paidAmount = '0';
			},
			'review',
		],
		['funds counted on the method', (f) => (f.bitcoin.paymentMethodPaid = '0.0001'), 'review'],
		['funds counted in the method total', (f) => (f.litecoin.totalPaid = '0.0001'), 'review'],
		['funds counted on the invoice', (f) => (f.invoice.paidAmount = '1'), 'review'],
		['a payment listed on a method', (f) => (f.bitcoin.payments = [{ id: 'tx' }]), 'review'],
	];
	it.each(cases)('treats %s', async (_name, change, expected) => {
		const f = await ready();
		change(f);
		expect((await f.status()).state).toBe(expected);
	});

	it.each(['Marked', 'PaidLate', 'PaidPartial', 'PaidOver', 'Invalid', 'Unknown'])(
		'holds %s invoices for review',
		async (additionalStatus) => {
			const f = await ready();
			f.settle();
			f.invoice.additionalStatus = additionalStatus;
			expect((await f.status()).state).toBe('review');
			expect(await f.notify()).toMatchObject({ status: 'pending', metadata: { state: 'review' } });
		},
	);

	it('holds a settled invoice that reports no paid amount', async () => {
		const f = await ready();
		f.settle();
		f.invoice.paidAmount = undefined;
		expect((await f.status()).state).toBe('review');
	});

	it('reports no paying method when the only payment row carries a zero total', async () => {
		const f = await ready();
		f.settle();
		f.bitcoin.paymentMethodPaid = '0';
		const event = await f.notify();
		expect(event).toMatchObject({ status: 'success', metadata: { state: 'settled' } });
		expect(event?.metadata).not.toHaveProperty('methodId');
	});

	it('moves past an expiry time with no funds to expired and with funds to review', async () => {
		const f = await ready();
		vi.useFakeTimers({ toFake: ['Date'] });
		vi.setSystemTime(Date.now() + 3_600_000);
		expect((await f.status()).state).toBe('expired');
		const g = await ready();
		g.bitcoin.totalPaid = '0.0001';
		expect((await g.status()).state).toBe('review');
	});

	it('does not wait on a partial payment once the invoice time is over', async () => {
		const f = await ready();
		f.invoice.additionalStatus = 'PaidPartial';
		f.invoice.paidAmount = '12';
		f.bitcoin.payments = [{ id: 'tx' }];
		vi.useFakeTimers({ toFake: ['Date'] });
		vi.setSystemTime(Date.now() + 3_600_000);
		expect((await f.status()).state).toBe('review');
	});

	it('never lets payment options come back once payment started or the invoice ended', async () => {
		for (const [status, state] of [
			['Expired', 'expired'],
			['Processing', 'checking'],
			['Invalid', 'review'],
		]) {
			const f = fixture();
			await f.setup();
			f.invoice.status = status;
			expect(await f.select()).toEqual({ ...terms, version: 2, state });
			f.invoice.status = 'New';
			expect((await f.status()).state).toBe('review');
			await expect(f.select('LTC-CHAIN')).resolves.toMatchObject({ state: 'review' });
		}
	});

	it('does not activate a method when the invoice has already moved on', async () => {
		const f = fixture();
		f.litecoin.activated = false;
		await f.server.create(terms);
		f.invoice.status = 'Processing';
		expect((await f.select('LTC-CHAIN')).state).toBe('checking');
		expect(f.fetcher.mock.calls.some(([path]) => String(path as string).endsWith('activate'))).toBe(
			false,
		);
	});

	it('holds a previously settled invoice when the store reports processing again', async () => {
		const { setup, settle, invoice, notify, orders } = fixture();
		await setup();
		settle();
		expect((await notify())?.status).toBe('success');
		invoice.status = 'Processing';
		expect(await notify()).toMatchObject({ status: 'pending', metadata: { state: 'review' } });
		expect(await orders.load()).toMatchObject({ observed: 'review' });
		invoice.status = 'Settled';
		expect((await notify())?.status).toBe('pending');
	});

	it('holds an invoice that expired and later settled', async () => {
		const f = await ready();
		f.invoice.status = 'Expired';
		expect((await f.status()).state).toBe('expired');
		f.settle();
		expect((await f.status()).state).toBe('review');
	});

	it('holds an invoice that was checking and then expired', async () => {
		const f = await ready();
		f.invoice.status = 'Processing';
		expect((await f.status()).state).toBe('checking');
		f.invoice.status = 'Expired';
		expect((await f.status()).state).toBe('review');
	});

	it('holds a settled invoice that returns to new or to a partial payment', async () => {
		for (const patch of [{ status: 'New' }, { status: 'New', additionalStatus: 'PaidPartial' }]) {
			const f = await ready();
			f.settle();
			expect((await f.status()).state).toBe('settled');
			Object.assign(f.invoice, patch);
			expect((await f.status()).state).toBe('review');
		}
	});
});

describe('BTCPay signed events and exact settlement', () => {
	it.each([{ type: 'InvoiceRefund' }, { manuallyMarked: true }, { overPaid: true }])(
		'persists a signed review hold across a restart and later settlement notifications %j',
		async (flag) => {
			const { setup, settle, notify, server, config } = fixture();
			await setup();
			settle();
			expect((await notify())?.status).toBe('success');
			expect((await notify(flag))?.metadata?.state).toBe('review');
			const restarted = createBTCPayServer(config);
			expect((await restarted.recheck(terms.orderId, paymentId)).state).toBe('review');
			expect((await notify({ deliveryId: 'later' }))?.status).toBe('pending');
			expect((await server.create(terms)).state).toBe('review');
		},
	);
	it('records a hold once and leaves an existing hold alone', async () => {
		const { setup, notify, orders } = fixture();
		await setup();
		await notify({ overPaid: true });
		const saves = orders.save.mock.calls.length;
		await notify({ overPaid: true, deliveryId: 'again' });
		expect(orders.save.mock.calls.length).toBe(saves);
	});
	it('saves a verified refund hold before an invoice lookup fails and ignores a mismatched invoice', async () => {
		const { setup, settle, notify, server, fetcher } = fixture();
		await setup();
		settle();
		await expect(notify({ type: 'InvoiceRefund', invoiceId: 'other' })).rejects.toThrow(
			'INVOICE_MISMATCH',
		);
		expect((await notify())?.status).toBe('success');
		fetcher.mockRejectedValueOnce(new Error('unavailable'));
		await expect(notify({ type: 'InvoiceRefund' })).rejects.toThrow('UPSTREAM_REQUEST_FAILED');
		expect((await server.recheck(terms.orderId, paymentId)).state).toBe('review');
	});
	it('does not authorize a stale invoice read after a concurrent refund', async () => {
		const { server, setup, settle, fetcher, notify, invoice } = fixture();
		await setup();
		settle();
		expect((await notify())?.status).toBe('success');
		fetcher.mockImplementationOnce(async () => {
			await notify({ type: 'InvoiceRefund' });
			return Response.json(invoice);
		});
		expect((await server.recheck(terms.orderId, paymentId)).state).toBe('review');
	});
	it('retries a contested hold and requires redelivery when storage cannot record it', async () => {
		const { setup, orders, notify, status } = fixture();
		await setup();
		orders.save
			.mockResolvedValueOnce(false)
			.mockResolvedValueOnce(false)
			.mockResolvedValueOnce(false);
		await expect(notify({ overPaid: true })).rejects.toThrow('ORDER_CHANGED');
		orders.save.mockResolvedValueOnce(false);
		await notify({ overPaid: true, deliveryId: 'redelivery' });
		expect((await status()).state).toBe('review');
	});
	it('preserves a signed invoice hold from an unfamiliar event without treating it as a payment', async () => {
		const { setup, settle, notify, server } = fixture();
		await setup();
		settle();
		expect(await notify({ type: 'InvoiceExtension' })).toBeNull();
		expect((await server.recheck(terms.orderId, paymentId)).state).toBe('settled');
		expect(await notify({ type: 'InvoiceExtension', overPaid: true })).toBeNull();
		expect((await server.recheck(terms.orderId, paymentId)).state).toBe('review');
	});
	it('applies the webhook size limit to UTF-8 bytes before validating the signature', async () => {
		const { verifier, orders } = fixture();
		const body = '€'.repeat(350000);
		await expect(verifier.verify(body, sign('different'))).rejects.toThrow('INVALID_BODY_SIZE');
		await expect(verifier.verify('a'.repeat(1048577), sign('x'))).rejects.toThrow(
			'INVALID_BODY_SIZE',
		);
		await expect(verifier.verify('', sign(''))).rejects.toThrow('INVALID_BODY_SIZE');
		expect(orders.load).not.toHaveBeenCalled();
	});
	it('reports the one method that received funds in the event metadata', async () => {
		const { setup, settle, notify, litecoin } = fixture();
		await setup();
		settle(litecoin);
		expect(await notify()).toMatchObject({
			status: 'success',
			amount: 24,
			currency: 'USD',
			metadata: {
				state: 'settled',
				exactAmount: '24.00',
				methodId: 'LTC-CHAIN',
				payCurrency: 'LTC',
				payAmount: '0.30000000',
			},
		});
	});
	it('reports no paying method when none or several received funds', async () => {
		const none = fixture();
		await none.setup();
		none.invoice.status = 'Settled';
		none.invoice.paidAmount = '24';
		const first = await none.notify();
		expect(first).toMatchObject({ status: 'success', metadata: { state: 'settled' } });
		for (const key of ['methodId', 'payCurrency', 'payAmount'])
			expect(first?.metadata).not.toHaveProperty(key);

		const two = fixture();
		await two.setup();
		two.settle();
		two.settle(two.litecoin);
		const second = await two.notify();
		expect(second).toMatchObject({ status: 'success', metadata: { state: 'settled' } });
		for (const key of ['methodId', 'payCurrency', 'payAmount'])
			expect(second?.metadata).not.toHaveProperty(key);
	});
	it('reports no paying method when the paid method has no currency or no paid total', async () => {
		const noCurrency = fixture();
		await noCurrency.setup();
		noCurrency.settle();
		noCurrency.bitcoin.currency = null;
		expect((await noCurrency.notify())?.metadata).not.toHaveProperty('methodId');

		const noTotal = fixture();
		await noTotal.setup();
		noTotal.settle();
		noTotal.bitcoin.paymentMethodPaid = undefined;
		expect((await noTotal.notify())?.metadata).not.toHaveProperty('methodId');
	});
	it('uses the original payment reference across retries and reads the current invoice every time', async () => {
		const { setup, settle, invoice, status, notify, verifier } = fixture();
		await setup();
		expect((await notify())?.status).toBe('pending');
		invoice.status = 'Processing';
		expect((await status()).state).toBe('checking');
		settle();
		const raw = JSON.stringify(event, null, 2);
		const result = await verifier.verify(Buffer.from(raw), new Headers(sign(raw)));
		expect(result).toMatchObject({
			provider: 'btcpayserver',
			kind: 'payment',
			paymentId: terms.orderId,
			status: 'success',
			amount: 24,
			currency: 'USD',
			metadata: { payAmount: '0.00040000', methodId: 'BTC-CHAIN', exactAmount: '24.00' },
		});
		expect(JSON.stringify(result)).not.toContain(terms.orderToken);
		expect(await notify({ deliveryId: 'attempt2', isRedelivery: true })).toMatchObject({
			paymentId: terms.orderId,
			status: 'success',
			metadata: { originalDeliveryId: 'attempt1' },
		});
		expect(await notify({ type: 'InvoiceRefund' })).toMatchObject({
			status: 'pending',
			metadata: { state: 'review' },
		});
		invoice.status = 'Invalid';
		expect((await status()).state).toBe('review');
	});
	it('defaults the original delivery id and maps an expired invoice to failed', async () => {
		const { setup, invoice, notify } = fixture();
		await setup();
		invoice.status = 'Expired';
		expect(
			await notify({ type: 'InvoiceExpired', deliveryId: 'only', originalDeliveryId: undefined }),
		).toMatchObject({
			status: 'failed',
			metadata: { state: 'expired', deliveryId: 'only', originalDeliveryId: 'only' },
		});
	});
	it('authenticates the exact bytes before any lookup and checks the store and webhook', async () => {
		const { notify, verifier, orders, fetcher } = fixture();
		const raw = JSON.stringify(event);
		await expect(verifier.verify(raw + ' ', sign(raw))).rejects.toThrow('INVALID_SIGNATURE');
		await expect(verifier.verify(event, sign(raw))).rejects.toThrow('RAW_BODY_REQUIRED');
		await expect(verifier.verify('{', sign('{'))).rejects.toThrow('INVALID_EVENT');
		await expect(
			verifier.verify(new Uint8Array([0xff, 0xfe]), sign(new Uint8Array([0xff, 0xfe]))),
		).rejects.toThrow('INVALID_EVENT');
		await expect(
			verifier.verify(raw, { 'BTCPay-Sig': 'bad', ...{ 'btcpay-sig': sign(raw)['BTCPay-Sig'] } }),
		).rejects.toThrow('INVALID_SIGNATURE');
		await expect(verifier.verify(raw, {})).rejects.toThrow('INVALID_SIGNATURE');
		await expect(verifier.verify(raw, new Headers())).rejects.toThrow('INVALID_SIGNATURE');
		await expect(verifier.verify(raw, { 'btcpay-sig': 'sha256=short' })).rejects.toThrow(
			'INVALID_SIGNATURE',
		);
		await expect(verifier.verify(raw)).rejects.toThrow('INVALID_RESPONSE');
		await expect(notify({ storeId: 'second' })).rejects.toThrow('WRONG_STORE');
		await expect(notify({ webhookId: 'second' })).rejects.toThrow('WRONG_WEBHOOK');
		expect(await notify({ type: 'PayoutCreated' })).toBeNull();
		expect(await notify({ type: 42 })).toBeNull();
		expect(orders.load).not.toHaveBeenCalled();
		expect(fetcher).not.toHaveBeenCalled();
	});
	it('accepts a lowercase header name and an uppercase signature', async () => {
		const { setup, verifier } = fixture();
		await setup();
		const raw = JSON.stringify(event);
		const signature = sign(raw)['BTCPay-Sig'];
		const upper = 'sha256=' + signature.slice(7).toUpperCase();
		expect(await verifier.verify(raw, { 'btcpay-sig': upper })).toMatchObject({
			provider: 'btcpayserver',
			status: 'pending',
		});
	});
	it('requires a webhook secret', async () => {
		const { server } = fixture();
		const verifier = createBTCPayServerVerifier({ server, webhookId, webhookSecret: '  ' });
		await expect(verifier.verify('{}', sign('{}'))).rejects.toThrow('webhookSecret required');
	});
	it('refuses an event with an invalid invoice or order reference', async () => {
		const { notify } = fixture();
		await expect(notify({ invoiceId: 'bad id' })).rejects.toThrow('INVALID_ID');
		await expect(notify({ metadata: {} })).rejects.toThrow('INVALID_ID');
		await expect(notify({ deliveryId: undefined })).rejects.toThrow('INVALID_ID');
	});
});
