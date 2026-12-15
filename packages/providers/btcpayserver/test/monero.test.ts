import { expect, it } from 'vitest';
import { invoiceMethods, paymentState, type BTCPayRoute } from '../src/invoice.js';

const destination = '8' + 'a'.repeat(94);
const rotated = '8' + 'b'.repeat(94);
const quote = {
	methodId: 'XMR-CHAIN',
	network: 'mainnet',
	currency: 'XMR',
	destination,
	amount: '0.1618',
	expiresAt: 1900000000000,
};
const order = {
	orderId: 'order',
	orderToken: 'token',
	invoiceId: 'invoice',
	amount: '24',
	currency: 'USD',
	quote,
	expiresAt: quote.expiresAt,
	revision: 1,
	scope: 'store',
};
const paid = {
	destination,
	status: 'Settled',
	value: quote.amount,
	id: 'a'.repeat(64) + '#0#1',
	receivedDate: 1800000000,
};
const raw = {
	activated: true,
	paymentMethodId: quote.methodId,
	currency: quote.currency,
	amount: quote.amount,
	due: '0',
	totalPaid: quote.amount,
	paymentMethodPaid: quote.amount,
	destination: rotated,
	payments: [paid],
};
const invoice = { status: 'Settled', additionalStatus: 'None', paidAmount: '24' };
function observe(changes: Record<string, unknown>, verified = true) {
	const route: BTCPayRoute = {
		methodId: quote.methodId,
		currency: quote.currency,
		network: quote.network,
		scale: 12,
		checkQuote: ({ destination, method }) =>
			verified && destination === quote.destination && method.destination === rotated,
	};
	return paymentState(
		order,
		invoice,
		invoiceMethods([{ ...raw, ...changes }], 'greenfield'),
		'greenfield',
		route,
	);
}
it('accepts a new Monero prompt only when the verified receipt pays the original subaddress', async () => {
	expect(await observe({})).toBe('settled');
	expect(await observe({}, false)).toBe('review');
	for (const destination of [rotated, undefined, null, 'wrong'])
		expect(await observe({ payments: [{ ...paid, destination }] })).toBe('review');
	for (const changes of [{ destination: 'bad' }, { payments: [] }, { payments: [paid, paid] }])
		expect(await observe(changes)).toBe('review');
});
