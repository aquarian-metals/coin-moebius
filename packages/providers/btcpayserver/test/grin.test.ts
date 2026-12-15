import { describe, expect, it, vi } from 'vitest';
import { createGrinExchange, type GrinExchangeOptions } from '../src/server.js';

const path = '/stores/store1/plugins/grin/invoices/012345abcde9';
const issuedSlatepack = 'BEGINSLATEPACK. Frst123\nTest456. ENDSLATEPACK.';
const responseSlatepack = 'BEGINSLATEPACK. RepLy123\r\nTest789. ENDSLATEPACK.';
const prompt = {
	grinInvoiceId: '012345abcde9',
	txSlateId: 'a8e50ebc-f8e6-4e1b-b6e0-d602798b7000',
	amountNanogrin: 1_000_000_007,
	slatepackAddress: 'tgrin1' + 'q'.repeat(58),
	slatepackMessage: issuedSlatepack,
};
const invoice = {
	storeId: 'store1',
	invoiceId: prompt.grinInvoiceId,
	orderId: 'invoice1',
	btcpayInvoiceId: 'invoice1',
	txSlateId: prompt.txSlateId,
	amountNanogrin: prompt.amountNanogrin,
	slatepackAddress: prompt.slatepackAddress,
	issuedSlatepack,
	confirmations: 0,
	status: 'Pending',
	redirectUrl: 'https://untrusted.invalid',
};

function fixture() {
	const request = vi.fn<GrinExchangeOptions['request']>().mockResolvedValue(invoice);
	const validateReply = vi.fn<GrinExchangeOptions['validateReply']>().mockResolvedValue(true);
	const options = {
		request,
		validateReply,
		storeId: invoice.storeId,
		invoiceId: invoice.btcpayInvoiceId,
		amount: '1.000000007',
		additionalData: { ...prompt },
		network: 'testnet',
		pluginVersion: '1.3.5',
		minConfirmations: 10,
		expiresAt: Date.now() + 60_000,
	} satisfies GrinExchangeOptions;
	return { request, validateReply, options };
}

describe('Grin plugin exchange', () => {
	it('validates the issued slate and wallet reply against the same invoice before a single submission', async () => {
		const { request, validateReply, options } = fixture();
		const exchange = createGrinExchange(options);
		options.additionalData.grinInvoiceId = 'abcdef012345';
		expect(await exchange.read()).toEqual({ state: 'reply', issuedSlatepack });
		request
			.mockResolvedValueOnce({ ...invoice, status: 'AwaitingResponse' })
			.mockResolvedValueOnce({ invoiceId: prompt.grinInvoiceId, status: 'Broadcast' });
		expect(await exchange.submit(responseSlatepack)).toEqual({ state: 'checking' });
		expect(validateReply).toHaveBeenCalledWith({
			storeId: 'store1',
			invoiceId: 'invoice1',
			grinInvoiceId: prompt.grinInvoiceId,
			txSlateId: prompt.txSlateId,
			amountNanogrin: 1_000_000_007n,
			slatepackAddress: prompt.slatepackAddress,
			issuedSlatepack,
			responseSlatepack,
		});
		expect(request.mock.calls).toEqual([[path], [path], [path + '/submit', { responseSlatepack }]]);
		expect(await exchange.read()).toEqual({ state: 'checking' });
		await expect(exchange.submit(responseSlatepack)).rejects.toThrow('GRIN_REPLY_CLOSED');
	});

	it('requires both confirmation status and depth and observes a later reorganization', async () => {
		const { request, options } = fixture();
		const exchange = createGrinExchange(options);
		for (const [status, confirmations] of [
			['Broadcast', 12],
			['Confirmed', 9],
		] as const) {
			request.mockResolvedValueOnce({ ...invoice, status, confirmations });
			expect(await exchange.read()).toEqual({ state: 'checking' });
		}
		request.mockResolvedValueOnce({ ...invoice, status: 'Confirmed', confirmations: 10 });
		expect(await exchange.read()).toEqual({
			state: 'confirmed',
			paymentId: prompt.txSlateId,
			confirmations: 10,
		});
		request.mockResolvedValueOnce({ ...invoice, status: 'Broadcast' });
		expect(await exchange.read()).toEqual({ state: 'checking' });
	});

	it('refuses an unsupported plugin, unsafe values, unknown network or missing validator before any request', () => {
		const { options, request } = fixture();
		for (const change of [
			{ pluginVersion: '2.0' },
			{ network: 'mainnet' },
			{ network: 'other' },
			{ validateReply: undefined },
			{ storeId: '../store' },
			{ invoiceId: '?' },
			{ expiresAt: 0 },
			{ minConfirmations: 0 },
			{ minConfirmations: 1.5 },
			{ amount: '1.0000000071' },
			{ amount: '1.000000008' },
			{ amount: '0', additionalData: { ...prompt, amountNanogrin: 0 } },
			{ amount: '9007199.254740992', additionalData: { ...prompt, amountNanogrin: 2 ** 53 } },
			{ additionalData: { ...prompt, txSlateId: '1234' } },
			{ additionalData: { ...prompt, grinInvoiceId: 'abc' } },
			{ additionalData: { ...prompt, slatepackAddress: 'foo' } },
			{ additionalData: { ...prompt, slatepackMessage: 'https://untrusted.invalid' } },
		]) {
			expect(() => createGrinExchange({ ...options, ...change } as GrinExchangeOptions)).toThrow();
		}
		expect(request).not.toHaveBeenCalled();
	});

	it.each([
		{ invoiceId: 'ffffffffff00' },
		{ btcpayInvoiceId: 'foreign' },
		{ storeId: 'foreign' },
		{ orderId: 'foreign' },
		{ txSlateId: 'foreign' },
		{ amountNanogrin: 1_000_000_008 },
		{ issuedSlatepack: responseSlatepack },
		{ slatepackAddress: 'foreign' },
		{ confirmations: 0.2 },
		{ confirmations: -1 },
		{ confirmations: 1 },
		{ status: 'Settled' },
	])('rejects conflicting plugin data %j without finalizing', async (change) => {
		const { options, request } = fixture();
		request.mockResolvedValueOnce({ ...invoice, ...change });
		await expect(createGrinExchange(options).submit(responseSlatepack)).rejects.toThrow();
		expect(request.mock.calls).toEqual([[path]]);
	});

	it('keeps closed and expired requests away from the wallet', async () => {
		const { options, request, validateReply } = fixture();
		request.mockResolvedValueOnce({ ...invoice, status: 'Expired' });
		for (const expiresAt of [options.expiresAt, Date.now() - 1]) {
			const exchange = createGrinExchange({ ...options, expiresAt });
			expect(await exchange.read()).toEqual({ state: 'expired' });
			await expect(exchange.submit(responseSlatepack)).rejects.toThrow('GRIN_REPLY_CLOSED');
		}
		expect(validateReply).not.toHaveBeenCalled();
		expect(request.mock.calls).toEqual([[path], [path]]);
	});

	it('rejects malformed messages, failed verification and validator errors without leaking contents', async () => {
		const { options, request, validateReply } = fixture();
		const exchange = createGrinExchange(options);
		for (const invalid of [
			'x'.repeat(1_000_001),
			responseSlatepack + 'extra',
			'BEGINSLATEPACK. 0. ENDSLATEPACK.',
			'',
		]) {
			await expect(exchange.submit(invalid)).rejects.toThrow('INVALID_SLATEPACK');
		}
		await expect(exchange.submit(issuedSlatepack.replace('\n', ' '))).rejects.toThrow(
			'INVALID_GRIN_REPLY',
		);
		expect(validateReply).not.toHaveBeenCalled();
		validateReply.mockResolvedValueOnce(false).mockRejectedValueOnce(new Error(responseSlatepack));
		await expect(exchange.submit(responseSlatepack)).rejects.toThrow('INVALID_GRIN_REPLY');
		await expect(exchange.submit(responseSlatepack)).rejects.toThrow(/GRIN_VALIDATION_FAILED$/);
		expect(request).not.toHaveBeenCalled();
	});

	it('rechecks expiry after the asynchronous reply validation and before sending the reply', async () => {
		const { options, request, validateReply } = fixture();
		vi.useFakeTimers();
		try {
			validateReply.mockImplementationOnce(() => {
				vi.setSystemTime(options.expiresAt);
				return true;
			});
			await expect(createGrinExchange(options).submit(responseSlatepack)).rejects.toThrow(
				'GRIN_REPLY_CLOSED',
			);
			expect(request.mock.calls).toEqual([[path]]);
		} finally {
			vi.useRealTimers();
		}
	});

	it('never sends a second reply after a concurrent attempt or uncertain submission', async () => {
		const { options, request } = fixture();
		const exchange = createGrinExchange(options);
		request.mockImplementation(async (_path, body) =>
			body ? { status: 'Broadcast', invoiceId: 'other' } : invoice,
		);
		const results = await Promise.allSettled([
			exchange.submit(responseSlatepack),
			exchange.submit(responseSlatepack),
		]);
		expect(results.map((result) => result.status)).toEqual(['rejected', 'rejected']);
		await expect(exchange.submit(responseSlatepack)).rejects.toThrow('GRIN_REPLY_CLOSED');
		expect(request.mock.calls.filter(([url]) => url.endsWith('/submit'))).toHaveLength(1);
	});
});
