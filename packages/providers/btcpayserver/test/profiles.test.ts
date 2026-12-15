import { createHmac } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import {
	createBTCPayServer,
	createBTCPayServerVerifier,
	type BTCPayOrder,
	type BTCPayProfile,
	type BTCPayRoute,
	type BTCPayServerConfig,
} from '../src/server.js';

const orderId = 'sdk_order';
const orderToken = 'private_buyer_credential';
const terms = { orderId, orderToken, amount: '24.00', currency: 'USD' };
const beamTerms = { ...terms, amount: '1.25', currency: 'BEAM' };
const invoiceId = 'invoice1';
const storeId = 'store1';
const invoices = '/api/v1/stores/store1/invoices';
const issued = Math.floor(Date.now() / 1000);
const expiry = issued + 3600;
const pirateAddress = 'zs' + 'q'.repeat(76);
const beamAddress = 'ab'.repeat(33);
const pirateAmount = '3.00000000';
const pirate = { methodId: 'ARRR', currency: 'ARRR', network: 'Pirate Chain' };
const beam = { methodId: 'BEAM', currency: 'BEAM', network: 'Beam Mimblewimble' };
const solana = { methodId: 'USDC-SOL', currency: 'USDC', network: 'Solana', assetId: 'mint_1' };
const ethereum = {
	methodId: 'USDC-ETH',
	currency: 'USDC',
	network: 'Ethereum',
	assetId: 'contract_1',
};
const pirateRoute: BTCPayRoute = {
	...pirate,
	scale: 8,
	checkQuote: ({ method, amount, destination }) =>
		method.rate === '8' && amount === pirateAmount && destination === pirateAddress,
};
const beamRoute: BTCPayRoute = {
	...beam,
	scale: 8,
	checkQuote: ({ destination }) => destination === beamAddress,
};

type Sample = Record<string, unknown>;

function setup(profile: BTCPayProfile, routes: BTCPayRoute[], methods: Sample[]) {
	const serverUrl = profile === 'beam' ? 'http://127.0.0.1:8420' : 'https://sandbox.example.test';
	const invoice: Sample = {
		id: invoiceId,
		storeId,
		metadata: { orderId },
		status: 'New',
		checkoutLink: serverUrl + '/i/' + invoiceId,
		...(profile === 'beam'
			? {
					orderId,
					currency: 'BEAM',
					amount: 1.25,
					amountDue: '1.25',
					amountPaid: '0',
					checkoutAddress: beamAddress,
					expirationTime: new Date(expiry * 1000).toISOString(),
					payments: [],
				}
			: {
					type: 'Standard',
					currency: 'USD',
					amount: '24.00',
					additionalStatus: 'None',
					expirationTime: expiry,
				}),
		...(profile === 'greenfield' && { paidAmount: '0', paymentMethods: methods }),
	};
	const fetcher = vi.fn<typeof fetch>(async (url, init) => {
		const path = typeof url === 'string' ? url : '';
		if (path === serverUrl + invoices && init?.method === 'POST') return Response.json(invoice);
		const read = serverUrl + invoices + '/' + invoiceId;
		if (profile === 'greenfield') {
			if (path === read + '?includePaymentMethods=true') return Response.json(invoice);
		} else {
			if (path === read) return Response.json(invoice);
			if (path === read + '/payment-methods') return Response.json(methods);
		}
		return new Response(null, { status: 404 });
	});
	let order: BTCPayOrder | null = null;
	const config: BTCPayServerConfig = {
		serverUrl,
		storeId,
		connectionId: 'server',
		generation: '1',
		mode: 'test',
		apiKey: 'sandbox_fixture',
		fetcher,
		profile,
		routes,
		isolatedBeamStore: profile === 'beam',
		orders: {
			async load(id) {
				return order?.orderId === id ? structuredClone(order) : null;
			},
			async save(next, expected) {
				if ((order?.revision ?? null) !== expected) return false;
				order = structuredClone(next);
				return true;
			},
		},
	};
	const server = createBTCPayServer(config);
	return { config, fetcher, invoice, server, methods };
}

function settle(method: Sample, amount: string) {
	Object.assign(method, {
		due: '0',
		paymentMethodPaid: amount,
		totalPaid: amount,
		payments: [
			{
				id: 'tx1',
				value: amount,
				status: 'Settled',
				destination: method.destination,
				receivedDate: issued,
			},
		],
	});
}

function pirateServer(patch: Sample = {}) {
	return setup(
		'pirate',
		[pirateRoute],
		[
			{
				paymentMethod: 'ARRR',
				cryptoCode: 'ARRR',
				amount: pirateAmount,
				due: pirateAmount,
				totalPaid: '0',
				paymentMethodPaid: '0',
				activated: true,
				rate: '8',
				destination: pirateAddress,
				paymentLink: 'Pirate:' + pirateAddress + '?amount=' + pirateAmount,
				payments: [],
				...patch,
			},
		],
	);
}

describe('PirateNetwork BTCPay', () => {
	it('uses the store invoice method endpoint, verifies the Pirate link and waits for settlement', async () => {
		const { server, methods, invoice, fetcher } = pirateServer();
		expect(await server.create(terms)).toEqual({
			version: 1,
			...terms,
			state: 'choose',
			methods: [pirate],
		});
		expect(await server.selectMethod(orderId, orderToken, 'ARRR')).toEqual({
			version: 1,
			...terms,
			state: 'instructions',
			instructions: {
				...pirate,
				amount: pirateAmount,
				destination: pirateAddress,
				expiresAt: expiry * 1000,
				uri: 'pirate:' + pirateAddress + '?amount=' + pirateAmount,
			},
		});
		invoice.status = 'Processing';
		expect((await server.status(orderId, orderToken)).state).toBe('checking');
		settle(methods[0], pirateAmount);
		invoice.status = 'Settled';
		expect((await server.status(orderId, orderToken)).state).toBe('settled');
		expect(fetcher.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(1);
	});

	it.each([
		{ rate: '0' },
		{ rate: '7.99' },
		{ paymentLink: 'pirate:' + pirateAddress + '?amount=2' },
		{ paymentLink: 'pirate:other?amount=' + pirateAmount },
		{ destination: 'invalid' },
		{ amount: '3.000000001', due: '3.000000001' },
	])('rejects a malformed or unverified quote %j', async (change) => {
		const { server } = pirateServer(change);
		await server.create(terms);
		await expect(server.selectMethod(orderId, orderToken, 'ARRR')).rejects.toThrow();
	});

	it('does not guess a legacy paymentMethod from a Greenfield paymentMethodId', async () => {
		const { server } = pirateServer({ paymentMethod: undefined, paymentMethodId: 'ARRR' });
		await expect(server.create(terms)).rejects.toThrow('INVALID_ID');
	});
});

function beamServer() {
	return setup(
		'beam',
		[beamRoute],
		[
			{
				paymentMethod: 'BEAM',
				cryptoCode: 'BEAM',
				destination: beamAddress,
				amount: '1.25',
				amountPaid: '0',
				totalPaid: '0',
				payments: [],
				rate: null,
			},
		],
	);
}

describe('Beam Mimblewimble compatibility server', () => {
	it('only accepts isolated mainnet BeamPay through a restricted proxy with receipt checks', () => {
		const { config, fetcher } = beamServer();
		const live = {
			...config,
			mode: 'live' as const,
			serverUrl: 'https://checkout.example.org',
			apiKey: 'cmbeam1_' + 'a'.repeat(64),
			verifyBeamReceipts: true,
			routes: [{ ...beamRoute, network: 'mainnet' }],
		};
		expect(() => createBTCPayServer(live)).not.toThrow();
		for (const change of [
			{ isolatedBeamStore: false },
			{ verifyBeamReceipts: false },
			{ apiKey: 'bps_' + 'a'.repeat(64) },
			{ routes: [{ ...beamRoute, network: 'regtest' }] },
		]) {
			expect(() => createBTCPayServer({ ...live, ...change })).toThrow();
		}
		expect(fetcher).not.toHaveBeenCalled();
	});
	it('requires isolation and the BEAM scale', () => {
		const { config, fetcher } = beamServer();
		expect(() => createBTCPayServer({ ...config, isolatedBeamStore: false })).toThrow();
		expect(() =>
			createBTCPayServer({ ...config, mode: 'live', serverUrl: 'https://sandbox.example.test' }),
		).toThrow();
		expect(() => createBTCPayServer({ ...config, routes: [{ ...beamRoute, scale: 6 }] })).toThrow();
		expect(fetcher).not.toHaveBeenCalled();
	});

	it.each([
		terms,
		{ ...beamTerms, amount: '0.29' },
		{ ...beamTerms, amount: '0.000000001' },
		{ ...beamTerms, amount: '90071992.54740992' },
	])(
		'refuses fiat or a conversion to groth that loses precision before creating the invoice %j',
		async (input) => {
			const { server, fetcher } = beamServer();
			await expect(server.create(input)).rejects.toThrow();
			expect(fetcher).not.toHaveBeenCalled();
		},
	);

	it('checks both the address and the BEAM amount against the original invoice', async () => {
		const { server, invoice } = beamServer();
		await server.create(beamTerms);
		invoice.checkoutAddress = 'cd'.repeat(33);
		await expect(server.selectMethod(orderId, orderToken, 'BEAM')).rejects.toThrow(
			'BEAM_QUOTE_MISMATCH',
		);
		invoice.checkoutAddress = beamAddress;
		invoice.amountDue = '1.24';
		await expect(server.selectMethod(orderId, orderToken, 'BEAM')).rejects.toThrow(
			'BEAM_QUOTE_MISMATCH',
		);
	});

	it('uses the Beam field names and never authorizes delivery from a signed settlement notice', async () => {
		const { server, invoice, methods, fetcher } = beamServer();
		expect(await server.create(beamTerms)).toEqual({
			version: 1,
			...beamTerms,
			state: 'choose',
			methods: [beam],
		});
		const init = fetcher.mock.calls[0][1];
		expect(init?.headers).toMatchObject({ Authorization: 'token sandbox_fixture' });
		expect(JSON.parse(typeof init?.body === 'string' ? init.body : 'null')).toMatchObject({
			orderId,
			metadata: { orderId },
			currency: 'BEAM',
			amount: '1.25',
		});
		expect(await server.selectMethod(orderId, orderToken, 'BEAM')).toEqual({
			version: 1,
			...beamTerms,
			state: 'instructions',
			instructions: {
				...beam,
				amount: '1.25',
				destination: beamAddress,
				expiresAt: expiry * 1000,
			},
		});
		const payments = [{ txId: 'beam_tx', value: 1.25, status: 'Completed', confirmations: 8 }];
		Object.assign(methods[0], { payments, totalPaid: '1.25', amountPaid: '1.25' });
		Object.assign(invoice, { status: 'Settled', amountPaid: '1.25', payments });
		expect((await server.status(orderId, orderToken)).state).toBe('review');
		const webhookSecret = 'sandbox_secret';
		const verifier = createBTCPayServerVerifier({
			server,
			webhookSecret,
			webhookId: 'beamWebhook',
		});
		const body = JSON.stringify({
			type: 'InvoiceSettled',
			orderId,
			storeId,
			invoiceId,
			metadata: { orderId },
			amount: 1.25,
			currency: 'BEAM',
			status: 'Settled',
		});
		const mac = createHmac('sha256', webhookSecret).update(body).digest('hex');
		const headers = { 'BTCPay-Sig': 'sha256=' + mac };
		const payment = await verifier.verify(body, headers);
		expect(payment).toMatchObject({
			status: 'pending',
			metadata: { state: 'review', deliveryId: expect.any(String) },
		});
		expect(JSON.stringify(payment)).not.toContain(mac);
		expect((await verifier.verify(body, headers))?.metadata.deliveryId).toBe(
			payment?.metadata.deliveryId,
		);
		await expect(verifier.verify(body + ' ', headers)).rejects.toThrow('INVALID_SIGNATURE');
	});
});

function pluginServer(amount = '24.000001') {
	const assets = [solana, ethereum];
	return setup(
		'greenfield',
		assets.map((asset) => ({
			...asset,
			scale: 6,
			checkQuote: ({ method }) =>
				(method.additionalData as Sample).contract === asset.assetId &&
				(method.additionalData as Sample).chain === asset.network
					? { memo: 'reference_1' }
					: false,
		})),
		assets.map((asset) => ({
			paymentMethodId: asset.methodId,
			currency: asset.currency,
			activated: true,
			amount,
			due: amount,
			totalPaid: '0',
			paymentMethodPaid: '0',
			payments: [],
			destination: 'recipient_' + asset.network,
			additionalData: { chain: asset.network, contract: asset.assetId },
		})),
	);
}

describe('Store-enabled Greenfield token routes', () => {
	it('retains each original quote when switching methods and restarting checkout', async () => {
		const { server, methods, config } = pluginServer();
		await server.create(terms);
		const initial = await server.selectMethod(orderId, orderToken, solana.methodId);
		const other = await server.selectMethod(orderId, orderToken, ethereum.methodId);
		const restarted = createBTCPayServer(config);
		methods[0].destination = 'replacement';
		await expect(restarted.selectMethod(orderId, orderToken, solana.methodId)).rejects.toThrow(
			'QUOTE_CHANGED',
		);
		expect(await restarted.status(orderId, orderToken)).toEqual(other);
		methods[0].destination = 'recipient_Solana';
		expect(await restarted.selectMethod(orderId, orderToken, solana.methodId)).toEqual(initial);
		expect(await restarted.selectMethod(orderId, orderToken, ethereum.methodId)).toEqual(other);
	});
	it('keeps the chosen network, asset, memo and six-decimal payment distinct from the USD price', async () => {
		const { server, invoice, methods } = pluginServer();
		expect(await server.create(terms)).toEqual({
			version: 1,
			...terms,
			state: 'choose',
			methods: [solana, ethereum],
		});
		expect(await server.selectMethod(orderId, orderToken, solana.methodId)).toEqual({
			version: 1,
			...terms,
			state: 'instructions',
			instructions: {
				...solana,
				amount: '24.000001',
				destination: 'recipient_Solana',
				memo: 'reference_1',
				expiresAt: expiry * 1000,
			},
		});
		settle(methods[0], '24.000001');
		Object.assign(invoice, { paidAmount: '24', status: 'Settled' });
		expect((await server.status(orderId, orderToken)).state).toBe('settled');
	});

	it('rechecks asset identity after the quote was issued', async () => {
		const { server, invoice, methods } = pluginServer();
		await server.create(terms);
		await server.selectMethod(orderId, orderToken, solana.methodId);
		settle(methods[0], '24.000001');
		(methods[0].additionalData as Sample).contract = 'wrong_mint';
		Object.assign(invoice, { paidAmount: '24', status: 'Settled' });
		expect((await server.status(orderId, orderToken)).state).toBe('review');
	});

	it('routes a payment on a different network with the same ticker to review', async () => {
		const { server, invoice, methods } = pluginServer();
		await server.create(terms);
		await server.selectMethod(orderId, orderToken, solana.methodId);
		settle(methods[1], '24.000001');
		Object.assign(invoice, { paidAmount: '24', status: 'Settled' });
		expect((await server.status(orderId, orderToken)).state).toBe('review');
	});

	it('preserves exact units past the safe integer range and rejects a fractional small unit', async () => {
		for (const amount of ['0.000001', '9007199254.740993', '24.0000001']) {
			const { server } = pluginServer(amount);
			await server.create(terms);
			const quote = server.selectMethod(orderId, orderToken, ethereum.methodId);
			if (amount === '24.0000001') await expect(quote).rejects.toThrow('PRECISION_LOSS');
			else expect(await quote).toMatchObject({ instructions: { ...ethereum, amount } });
		}
	});

	it('refuses a substituted asset before persisting instructions', async () => {
		const { server, methods } = pluginServer();
		await server.create(terms);
		(methods[0].additionalData as Sample).contract = 'other_mint';
		await expect(server.selectMethod(orderId, orderToken, solana.methodId)).rejects.toThrow(
			'UNVERIFIED_QUOTE',
		);
	});
});

describe('isolated Beam wallet receipts', () => {
	async function receipt(patch: Sample = {}, invoicePatch: Sample = {}) {
		const { config, invoice, methods, fetcher } = beamServer();
		const txId = 'ab'.repeat(16);
		const row = {
			txId,
			status: 3,
			statusString: 'received',
			height: 9,
			assetId: 0,
			receiver: beamAddress,
			amount: 1.25,
			confirmations: 10,
			kernel: 'cd'.repeat(32),
			createTime: issued,
			...patch,
		};
		const server = createBTCPayServer({
			...config,
			verifyBeamReceipts: true,
			fetcher: async (url, init) =>
				typeof url === 'string' && url.endsWith('/BEAM/wallet/transactions?count=200')
					? Response.json([row])
					: fetcher(url, init),
		});
		await server.create(beamTerms);
		await server.selectMethod(orderId, orderToken, 'BEAM');
		const payments = [
			{
				txId,
				value: 1.25,
				status: 'Registering',
				confirmations: 0,
				receivedTime: new Date(issued * 1000).toISOString(),
			},
		];
		Object.assign(methods[0], { payments, totalPaid: '1.25', amountPaid: '1.25' });
		Object.assign(invoice, {
			payments,
			amountDue: '0',
			status: 'Settled',
			amountPaid: '1.25',
			createdTime: new Date(issued * 1000).toISOString().slice(0, -1),
			...invoicePatch,
		});
		return { server, row };
	}
	it('checks the receiving wallet before accepting a signed settlement, including a replay', async () => {
		const { server, row } = await receipt({ confirmations: 9 });
		expect((await server.status(orderId, orderToken)).state).toBe('checking');
		row.confirmations = 10;
		const webhookSecret = 'local_secret';
		const verifier = createBTCPayServerVerifier({ server, webhookSecret, webhookId: 'local' });
		for (const amount of [2, 1.25, 1.25]) {
			const body = JSON.stringify({
				type: 'InvoiceSettled',
				orderId,
				storeId,
				invoiceId,
				amount,
				currency: 'BEAM',
				status: 'Settled',
			});
			const sig = 'sha256=' + createHmac('sha256', webhookSecret).update(body).digest('hex');
			expect((await verifier.verify(body, { 'BTCPay-Sig': sig }))?.status).toBe(
				amount === 2 ? 'pending' : 'success',
			);
		}
	});
	it.each([
		{ assetId: 2 },
		{ confirmations: -1 },
		{ amount: 2 },
		{ receiver: 'other' },
		{ statusString: 'sent' },
		{ status: 0 },
		{ height: 0 },
		{ kernel: '00'.repeat(32) },
		{ createTime: issued - 1 },
		{ txId: 'cd'.repeat(16) },
	])('holds conflicting transaction %j', async (patch) => {
		const { server } = await receipt(patch);
		expect((await server.status(orderId, orderToken)).state).toBe('review');
	});
	it.each([
		{ amountDue: '1' },
		{ amountPaid: '2' },
		{ payments: [] },
		{ createdTime: 'invalid' },
		{ checkoutAddress: 'other' },
	])('holds a conflicting invoice %j', async (patch) => {
		const { server } = await receipt({}, patch);
		expect((await server.status(orderId, orderToken)).state).toBe('review');
	});
});

it('binds legacy Pirate webhooks without metadata to the stored invoice after signature verification', async () => {
	const { server } = pirateServer();
	await server.create(terms);
	await server.selectMethod(orderId, orderToken, 'ARRR');
	const webhookSecret = 'local_secret';
	const verifier = createBTCPayServerVerifier({
		server,
		webhookSecret,
		webhookId: 'hook',
		pirateOrderId: orderId,
	});
	function send(patch: Sample) {
		const body = JSON.stringify({
			type: 'InvoiceSettled',
			storeId,
			invoiceId,
			webhookId: 'hook',
			deliveryId: 'delivery',
			...patch,
		});
		const sig = 'sha256=' + createHmac('sha256', webhookSecret).update(body).digest('hex');
		return verifier.verify(body, { 'BTCPay-Sig': sig });
	}
	expect(await send({})).toMatchObject({ status: 'pending', paymentId: orderId });
	await expect(send({ orderId: 'other' })).rejects.toThrow();
	await expect(send({ invoiceId: 'other' })).rejects.toThrow();
	await expect(send({ metadata: { orderId: 'other' } })).rejects.toThrow();
});

describe('BeamPay invoice permissions', () => {
	function directStore() {
		const { config, fetcher, invoice, methods } = beamServer();
		const apiKey = 'bps_' + 'a'.repeat(64);
		const permissions = [
			'btcpay.store.cancreateinvoice:store1',
			'btcpay.store.canviewinvoices:store1',
		];
		const info = { network: 'regtest', walletConnected: true, supportedPaymentMethods: ['BEAM'] };
		const access = { status: 403, detail: 'User session required' };
		const fallback = fetcher.getMockImplementation()!;
		fetcher.mockImplementation(async (url, init) => {
			const path = new URL(typeof url === 'string' ? url : '').pathname;
			if (path.endsWith('/server/info')) return Response.json(info);
			if (path.endsWith('/stores/store1'))
				return Response.json({ detail: access.detail }, { status: access.status });
			if (path.endsWith('/api-keys/current'))
				return Response.json({ apiKey: 'bps_aaaa...', permissions });
			if (path === invoices && init?.method === 'GET') return Response.json([]);
			return fallback(url, init);
		});
		const server = createBTCPayServer({
			...config,
			apiKey,
			verifyBeamInvoices: true,
			routes: [{ ...beamRoute, network: 'regtest' }],
		});
		const webhookSecret = 'private_test_secret';
		const verifier = createBTCPayServerVerifier({ server, webhookSecret, webhookId: 'hook' });
		const notify = (patch: Sample = {}) => {
			const body = JSON.stringify({
				storeId,
				invoiceId,
				orderId,
				type: 'InvoiceSettled',
				status: 'Settled',
				amount: 1.25,
				currency: 'BEAM',
				...patch,
			});
			const mac = createHmac('sha256', webhookSecret).update(body).digest('hex');
			return verifier.verify(body, { 'BTCPay-Sig': 'sha256=' + mac });
		};
		return { server, notify, fetcher, info, permissions, access, invoice, methods };
	}
	it('rejects legacy servers, broad grants, extra permissions, wrong stores and wrong networks before creating invoices', async () => {
		const { server, access, permissions, info, fetcher } = directStore();
		access.status = 200;
		await expect(server.create(beamTerms)).rejects.toThrow();
		access.status = 403;
		for (const invalid of [
			'btcpay.store.cancreateinvoice',
			'btcpay.store.cancreateinvoice:other',
			'all',
		]) {
			permissions[0] = invalid;
			await expect(server.create(beamTerms)).rejects.toThrow();
		}
		permissions[0] = 'btcpay.store.cancreateinvoice:store1';
		permissions.push('all');
		await expect(server.create(beamTerms)).rejects.toThrow();
		permissions.pop();
		info.network = 'mainnet';
		await expect(server.create(beamTerms)).rejects.toThrow();
		expect(fetcher.mock.calls.every(([, init]) => init?.method === 'GET')).toBe(true);
	});
	it.each(['HighSpeed', 'MediumSpeed', 'LowMediumSpeed', 'LowSpeed'])(
		'waits for signed automatic settlement under %s',
		async (speedPolicy) => {
			const { server, notify, fetcher, invoice, methods } = directStore();
			invoice.checkoutLink = 'http://127.0.0.1:8420/i/invoice1';
			invoice.checkout = { speedPolicy, paymentTolerance: 0 };
			invoice.createdTime = new Date(issued * 1000).toISOString();
			await server.create(beamTerms);
			const post = fetcher.mock.calls.find(([, init]) => init?.method === 'POST');
			expect(
				JSON.parse(typeof post?.[1]?.body === 'string' ? post[1].body : 'null').checkout,
			).not.toHaveProperty('speedPolicy');
			await server.selectMethod(orderId, orderToken, 'BEAM');
			const payments = [
				{
					txId: 'ab'.repeat(16),
					value: 1.25,
					status: 'Registering',
					confirmations: 0,
					receivedTime: new Date(issued * 1000).toISOString(),
				},
			];
			Object.assign(methods[0], { payments, totalPaid: '1.25', amountPaid: '1.25' });
			Object.assign(invoice, {
				status: 'Processing',
				amountDue: '0',
				amountPaid: '1.25',
				payments,
			});
			expect((await notify())?.status).toBe('pending');
			invoice.status = 'Settled';
			expect((await server.status(orderId, orderToken)).state).toBe('checking');
			expect((await notify({ metadata: { orderId } }))?.status).toBe('pending');
			expect((await notify({ amount: 2 }))?.status).toBe('pending');
			expect((await notify())?.status).toBe('success');
			expect((await notify({ metadata: { orderId } }))?.status).toBe('pending');
			expect((await notify())?.status).toBe('success');
			expect((await server.status(orderId, orderToken)).state).toBe('settled');
			expect(
				fetcher.mock.calls.some(([url]) => typeof url === 'string' && url.includes('/wallet/')),
			).toBe(false);
			payments[0].txId = 'cd'.repeat(16);
			expect((await server.status(orderId, orderToken)).state).toBe('review');
		},
	);
});
