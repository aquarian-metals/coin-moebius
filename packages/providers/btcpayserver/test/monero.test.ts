import { expect, it } from 'vitest';
import { createBTCPayServer, type BTCPayOrder } from '../src/server.js';
const now = Math.floor(Date.now() / 1000);
const destination = '8' + 'a'.repeat(94);
const rotated = '8' + 'b'.repeat(94);
const quote = { methodId: 'XMR-CHAIN', currency: 'XMR', network: 'mainnet', amount: '0.1618' };
const terms = { orderId: 'order', orderToken: 'token', amount: '24', currency: 'USD' };
const paid = {
	destination,
	status: 'Settled',
	value: quote.amount,
	id: 'a'.repeat(64) + '#0#1',
	receivedDate: now,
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
async function observe(changes: Record<string, unknown>, verified = true) {
	let saved: BTCPayOrder | null = null;
	let settled = false;
	const server = createBTCPayServer({
		serverUrl: 'https://store.example.test',
		storeId: 'store',
		apiKey: 'test-only',
		mode: 'test',
		generation: 'one',
		connectionId: 'one',
		orders: {
			load: async () => saved,
			save: async (next) => {
				saved = structuredClone(next);
				return true;
			},
		},
		routes: [
			{
				methodId: quote.methodId,
				currency: quote.currency,
				network: quote.network,
				scale: 12,
				checkQuote: ({ destination: original, method }) =>
					original === destination && (!settled || (verified && method.destination === rotated)),
			},
		],
		fetcher: async (url) => {
			const invoice = {
				id: 'invoice',
				storeId: 'store',
				type: 'Standard',
				currency: 'USD',
				amount: '24',
				metadata: { orderId: terms.orderId },
				expirationTime: now + 900,
				additionalStatus: 'None',
				status: settled ? 'Settled' : 'New',
				paidAmount: settled ? '24' : '0',
				paymentMethods: [
					settled
						? { ...raw, ...changes }
						: {
								...raw,
								destination,
								due: quote.amount,
								totalPaid: '0',
								paymentMethodPaid: '0',
								payments: [],
							},
				],
			};
			return Response.json(
				typeof url === 'string' && url.includes('?orderId=') ? [invoice] : invoice,
			);
		},
	});
	await server.create(terms);
	const selected = await server.selectMethod(terms.orderId, terms.orderToken, quote.methodId);
	expect(selected.state).toBe('instructions');
	settled = true;
	return (await server.status(terms.orderId, terms.orderToken)).state;
}
it('accepts a new Monero prompt only when the verified receipt pays the original subaddress', async () => {
	expect(await observe({})).toBe('settled');
	expect(await observe({}, false)).toBe('review');
	for (const destination of [rotated, undefined, null, 'wrong'])
		expect(await observe({ payments: [{ ...paid, destination }] })).toBe('review');
	for (const changes of [{ destination: 'bad' }, { payments: [] }, { payments: [paid, paid] }])
		expect(await observe(changes)).toBe('review');
});
