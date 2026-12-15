import { createHmac } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import {
	createBTCPayServer,
	createBTCPayServerVerifier,
	type BTCPayOrder,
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
const address = 'bcrt1qexample00000000';
const route = {
	methodId: 'BTC-CHAIN',
	currency: 'BTC',
	scale: 8,
	network: 'regtest',
	checkQuote: ({ destination }: { destination: string }) => destination === address,
};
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

function sign(body: string) {
	return {
		'BTCPay-Sig': 'sha256=' + createHmac('sha256', webhookSecret).update(body).digest('hex'),
	};
}

function fixture(overrides: Partial<BTCPayServerConfig> = {}) {
	const bitcoin = {
		paymentMethodId: 'BTC-CHAIN',
		currency: 'BTC',
		amount: '0.00040000',
		due: '0.00040000',
		paymentMethodPaid: '0',
		totalPaid: '0',
		activated: true,
		destination: address,
		additionalData: { unexpected: 'private-plugin-field' },
		payments: [] as Record<string, unknown>[],
	};
	const unknown = { ...bitcoin, paymentMethodId: 'PLUGIN-X', currency: 'EXAMPLE' };
	const invoice = {
		id: paymentId,
		storeId,
		type: 'Standard',
		amount: '24',
		paidAmount: '0',
		currency: 'USD',
		checkoutLink: base + '/i/' + paymentId,
		status: 'New',
		additionalStatus: 'None',
		metadata: { orderId: terms.orderId },
		expirationTime: now + 900,
		paymentMethods: [bitcoin, unknown],
	};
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
			bitcoin.activated = true;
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
		routes: [route],
		orders,
		...overrides,
	};
	const server = createBTCPayServer(config);
	const verifier = createBTCPayServerVerifier({ server, webhookId, webhookSecret });
	const notify = (patch: Record<string, unknown> = {}) => {
		const body = JSON.stringify({ ...event, ...patch });
		return verifier.verify(body, sign(body));
	};
	const select = () => server.selectMethod(terms.orderId, terms.orderToken, route.methodId);
	const status = () => server.status(terms.orderId, terms.orderToken);
	function settle() {
		invoice.status = 'Settled';
		invoice.paidAmount = '24.0';
		bitcoin.paymentMethodPaid = bitcoin.amount;
		bitcoin.totalPaid = bitcoin.amount;
		bitcoin.due = '0';
		bitcoin.payments = [
			{
				id: 'tx#0',
				value: bitcoin.amount,
				status: 'Settled',
				receivedDate: now,
				destination: address,
			},
		];
	}
	async function setup() {
		await server.create(terms);
		await select();
	}
	return {
		server,
		config,
		orders,
		verifier,
		fetcher,
		invoice,
		bitcoin,
		unknown,
		notify,
		setup,
		settle,
		select,
		status,
	};
}

describe('BTCPay server checkout', () => {
	it('matches a Sepolia ETH receipt by address bytes while rejecting other destinations', async () => {
		const to = '0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed';
		const eth = {
			methodId: 'ETH-SEPOLIA',
			network: 'testnet',
			currency: 'ETH',
			scale: 18,
			checkQuote: () => true,
		};
		async function check(destination: string) {
			const { server, bitcoin: method, settle, status } = fixture({ routes: [eth] });
			Object.assign(method, {
				paymentMethodId: eth.methodId,
				currency: eth.currency,
				destination: to,
				amount: '0.05',
				due: '0.05',
			});
			await server.create(terms);
			await server.selectMethod(terms.orderId, terms.orderToken, eth.methodId);
			settle();
			method.payments[0].destination = destination;
			return (await status()).state;
		}
		expect(await check(to.toLowerCase())).toBe('settled');
		expect(await check('0xbeef000000000000000000000000000000000123')).toBe('review');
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
	it.each(['24.00000000000000001', '9007199254740993', '0.000000000123456789012345678901'])(
		'rejects a lossy price %s before reserving an order',
		async (amount) => {
			const { server, orders, fetcher } = fixture();
			await expect(server.create({ ...terms, amount })).rejects.toThrow('PRICE_PRECISION_LOSS');
			expect(orders.save).not.toHaveBeenCalled();
			expect(fetcher).not.toHaveBeenCalled();
		},
	);
	it('creates an open invoice, lists configured methods and activates only the selected method', async () => {
		const { server, bitcoin, fetcher, select, status } = fixture();
		bitcoin.activated = false;
		const result = await server.create(terms);
		expect(result).toEqual({
			...terms,
			version: 1,
			state: 'choose',
			methods: [{ methodId: 'BTC-CHAIN', currency: 'BTC', network: 'regtest' }],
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
				paymentMethods: ['BTC-CHAIN'],
				paymentTolerance: 0,
				redirectAutomatically: false,
			},
		});
		expect(await server.inventory(terms.orderId, terms.orderToken)).toEqual([
			{ methodId: 'BTC-CHAIN', currency: 'BTC', activated: false, configured: true },
			{ methodId: 'PLUGIN-X', currency: 'EXAMPLE', activated: true, configured: false },
		]);
		await expect(server.selectMethod(terms.orderId, terms.orderToken, 'PLUGIN-X')).rejects.toThrow(
			'METHOD_NOT_OFFERED',
		);
		const response = await select();
		expect(response).toMatchObject({
			state: 'instructions',
			instructions: {
				destination: address,
				uri: 'bitcoin:' + address + '?amount=0.00040000',
				amount: '0.00040000',
				expiresAt: (now + 900) * 1000,
			},
		});
		expect(JSON.stringify(response)).not.toMatch(
			/private-plugin|private-test-key|checkoutLink|invoice123/,
		);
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
	it('uses a canonical catalog currency and leaves confirmation count to the store', async () => {
		const { server, fetcher } = fixture();
		expect((await server.create({ ...terms, currency: 'usd' })).currency).toBe('USD');
		const body = fetcher.mock.calls[0][1]?.body;
		expect(JSON.parse(typeof body === 'string' ? body : 'null').checkout).not.toHaveProperty(
			'speedPolicy',
		);
	});
	it('requires a buyer token distinct from the public order ID before saving or sending', async () => {
		const { server, orders, fetcher } = fixture();
		await expect(server.create({ ...terms, orderToken: terms.orderId })).rejects.toThrow(
			'INVALID_ORDER_TOKEN',
		);
		expect(orders.save).not.toHaveBeenCalled();
		expect(fetcher).not.toHaveBeenCalled();
	});

	it('retains an identical quote after a database changes key order and the API omits trailing zeroes', async () => {
		const { setup, status, bitcoin, orders } = fixture();
		await setup();
		const saved = await orders.load();
		if (!saved?.quote) throw Error('missing quote');
		const quote = saved.quote;
		saved.quote = Object.fromEntries(Object.entries(quote).reverse()) as typeof quote;
		await orders.save(saved, saved.revision);
		bitcoin.amount = bitcoin.due = '0.0004';
		expect(await status()).toMatchObject({ state: 'instructions', instructions: quote });
	});

	it('waits after an in-time partial transfer and settles only after both parts match', async () => {
		const { setup, status, settle, invoice, bitcoin } = fixture();
		await setup();
		invoice.additionalStatus = 'PaidPartial';
		invoice.paidAmount = '12';
		bitcoin.totalPaid = bitcoin.paymentMethodPaid = bitcoin.due = '0.0002';
		const first = {
			id: 'tx#1',
			value: '0.0002',
			receivedDate: now,
			destination: address,
			status: 'Settled',
		};
		bitcoin.payments = [first];
		expect((await status()).state).toBe('checking');
		settle();
		invoice.additionalStatus = 'None';
		bitcoin.payments = [first, { ...first, id: 'tx#2' }];
		expect((await status()).state).toBe('settled');
	});

	it('holds a split payment if the store adds a fee after the original quote', async () => {
		const { setup, invoice, bitcoin, status, settle } = fixture();
		await setup();
		invoice.additionalStatus = 'PaidPartial';
		invoice.paidAmount = '12';
		bitcoin.amount = '0.0005';
		bitcoin.due = '0.0003';
		bitcoin.totalPaid = bitcoin.paymentMethodPaid = '0.0002';
		bitcoin.payments = [
			{
				id: 'first',
				value: '0.0002',
				receivedDate: now,
				destination: address,
				status: 'Processing',
			},
		];
		expect((await status()).state).toBe('review');
		invoice.additionalStatus = 'None';
		bitcoin.amount = '0.0004';
		settle();
		expect((await status()).state).toBe('review');
	});
	it('recovers a lost creation response without issuing a second POST', async () => {
		const { server, fetcher } = fixture();
		fetcher.mockRejectedValueOnce(new Error('lost reply'));
		expect((await server.create(terms)).state).toBe('choose');
		expect((await server.create(terms)).state).toBe('choose');
		expect(fetcher.mock.calls[1][0]).toBe(invoices + '?orderId=purchase&includeArchived=true');
		expect(fetcher.mock.calls.filter(([, o]) => o?.method === 'POST')).toHaveLength(1);
		await expect(server.create({ ...terms, amount: '1' })).rejects.toThrow('ORDER_MISMATCH');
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
	it.each([
		{ amount: '24.00000000000000001' },
		{ type: 'TopUp' },
		{ storeId: 'wrong' },
		{ metadata: { orderId: 'other' } },
		{ currency: 'EUR' },
		{ checkoutLink: 'https://other.example.test/i/invoice123' },
		{ expirationTime: 'tomorrow' },
	])('refuses mismatched creation response %j', async (patch) => {
		const { invoice, server } = fixture();
		Object.assign(invoice, patch);
		await expect(server.create(terms)).rejects.toThrow();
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
	it('limits loopback transport to local test mode', () => {
		expect(() => fixture({ serverUrl: 'http://127.0.0.1:43128', mode: 'live' })).toThrow();
		expect(() => fixture({ serverUrl: 'http://127.0.0.1:43128' })).not.toThrow();
	});
	it('rejects a bad buyer token, cross-invoice read, redirects and excessive responses', async () => {
		const { server, fetcher, status, invoice } = fixture();
		await server.create(terms);
		await expect(server.status(terms.orderId, 'wrong')).rejects.toThrow('ORDER_MISMATCH');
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
	it.each(['0', '-1', '1e1', '0.', ' 1', 'NaN', '1.0000000000000000000000000000001'])(
		'refuses nonpositive or malformed price %s before I/O',
		async (amount) => {
			const { server, fetcher } = fixture();
			await expect(server.create({ ...terms, amount })).rejects.toThrow('INVALID_AMOUNT');
			expect(fetcher).not.toHaveBeenCalled();
		},
	);
	it('rejects a different price for a method already shown', async () => {
		const { setup, bitcoin, status } = fixture();
		await setup();
		bitcoin.amount = bitcoin.due = '0.00040001';
		await expect(status()).rejects.toThrow('QUOTE_CHANGED');
	});
	it('fails closed for unknown and unavailable methods', async () => {
		const { invoice, unknown, server } = fixture();
		invoice.paymentMethods = [unknown];
		expect((await server.create(terms)).state).toBe('review');
		invoice.paymentMethods.push(unknown);
		await expect(server.recover(terms.orderId)).rejects.toThrow('DUPLICATE_METHOD');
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
		expect(orders.load).not.toHaveBeenCalled();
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
			metadata: { payAmount: '0.00040000', exactAmount: '24.00' },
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
	it('authenticates the exact bytes before any lookup and checks the store and webhook', async () => {
		const { notify, verifier, orders, fetcher } = fixture();
		const raw = JSON.stringify(event);
		await expect(verifier.verify(raw + ' ', sign(raw))).rejects.toThrow('INVALID_SIGNATURE');
		await expect(verifier.verify(event, sign(raw))).rejects.toThrow('RAW_BODY_REQUIRED');
		await expect(verifier.verify('{', sign('{'))).rejects.toThrow('INVALID_EVENT');
		await expect(
			verifier.verify(raw, { 'BTCPay-Sig': 'bad', ...{ 'btcpay-sig': sign(raw)['BTCPay-Sig'] } }),
		).rejects.toThrow('INVALID_SIGNATURE');
		await expect(notify({ storeId: 'second' })).rejects.toThrow('WRONG_STORE');
		await expect(notify({ webhookId: 'second' })).rejects.toThrow('WRONG_WEBHOOK');
		expect(await notify({ type: 'PayoutCreated' })).toBeNull();
		expect(orders.load).not.toHaveBeenCalled();
		expect(fetcher).not.toHaveBeenCalled();
	});
	it.each(['Marked', 'PaidLate', 'PaidPartial', 'PaidOver', 'Invalid', 'Unknown'])(
		'holds %s invoices for review',
		async (additionalStatus) => {
			const { setup, settle, invoice, notify } = fixture();
			await setup();
			settle();
			invoice.additionalStatus = additionalStatus;
			expect(await notify()).toMatchObject({ status: 'pending', metadata: { state: 'review' } });
		},
	);
	it('will not show instructions again when payment has started or the invoice expired', async () => {
		for (const [status, state] of [
			['Expired', 'expired'],
			['Processing', 'checking'],
			['Invalid', 'review'],
		]) {
			const f = fixture();
			await f.setup();
			f.invoice.status = status;
			expect(await f.select()).toEqual({ ...terms, version: 1, state });
			f.invoice.status = 'New';
			expect((await f.status()).state).toBe('review');
		}
	});
	it('compares split payments in integer units for every split across a cent boundary', async () => {
		for (const difference of [-1n, 0n, 1n]) {
			for (const part of [1n, 499n, 999n, 1000n, 1001n, 39998n]) {
				const { setup, settle, bitcoin, status } = fixture();
				await setup();
				settle();
				const decimal = (n: bigint) => '0.' + n.toString().padStart(8, '0');
				bitcoin.payments = [
					{ ...bitcoin.payments[0], value: decimal(part) },
					{ ...bitcoin.payments[0], id: 'tx#1', value: decimal(40000n - part + difference) },
				];
				expect((await status()).state).toBe(difference === 0n ? 'settled' : 'review');
			}
		}
	});
	it.each([
		'missing',
		'unaccounted',
		'processing',
		'wrongDestination',
		'late',
		'duplicate',
		'mixed',
		'wrongAsset',
		'unpaid',
		'wrongPrice',
	])('holds %s evidence for review', async (reason) => {
		const { setup, settle, bitcoin, unknown, invoice, status } = fixture();
		await setup();
		settle();
		const payment = bitcoin.payments[0];
		if (reason === 'missing') bitcoin.payments = [];
		if (reason === 'unaccounted') payment.accounted = false;
		if (reason === 'processing') payment.status = 'Processing';
		if (reason === 'wrongDestination') payment.destination = 'other';
		if (reason === 'late') payment.receivedDate = invoice.expirationTime;
		if (reason === 'duplicate')
			bitcoin.payments = [
				{ ...payment, value: '0.0002' },
				{ ...payment, value: '0.0002' },
			];
		if (reason === 'mixed') unknown.paymentMethodPaid = '0.1';
		if (reason === 'wrongAsset') bitcoin.currency = 'DOGE';
		if (reason === 'unpaid') bitcoin.due = '0.01';
		if (reason === 'wrongPrice') invoice.paidAmount = '23.99';
		expect((await status()).state).toBe('review');
	});
});
