import type { BTCPayCheckout, BTCPayRoute } from './contract.js';
import { currencyCode, decimal, ensure, eventAmount, identifier, routeInfo } from './contract.js';
import type { BTCPayOrder, BTCPayOrders, BTCPayTerms } from './invoice.js';
import { checkInvoice, invoiceMethods, paidWith, paymentState } from './invoice.js';
import { InvoiceRefused, list, transport, type BTCPayConnection } from './transport.js';

export interface BTCPayServerConfig extends BTCPayConnection {
	orders: BTCPayOrders;
	routes: BTCPayRoute[];
}

export type BTCPayServer = ReturnType<typeof createBTCPayServer>;

function termsFor(input: BTCPayTerms): BTCPayTerms {
	ensure(input.orderId !== input.orderToken, 'INVALID_ORDER_TOKEN');
	eventAmount(input.amount);
	return {
		orderId: identifier(input.orderId),
		orderToken: identifier(input.orderToken),
		currency: currencyCode(input.currency).toUpperCase(),
		amount: decimal(input.amount),
	};
}

export function createBTCPayServer(config: BTCPayServerConfig) {
	const { origin, scope, request } = transport(config);
	const { orders, storeId } = config;
	const routes = new Map<string, BTCPayRoute>();
	for (const entry of config.routes) {
		const route = routeInfo(entry);
		ensure(!routes.has(route.methodId), 'INVALID_ROUTE');
		routes.set(route.methodId, route);
	}
	ensure(routes.size > 0 && routes.size <= 100, 'INVALID_ROUTES');
	const invoices = '/api/v1/stores/' + storeId + '/invoices';

	async function load(id: string) {
		const order = await orders.load(identifier(id));
		ensure(order?.orderId === id && order.scope === scope, 'ORDER_MISMATCH');
		return order;
	}

	async function save(order: BTCPayOrder, patch: Partial<BTCPayOrder>) {
		const next = { ...order, ...patch, revision: order.revision + 1 };
		ensure(await orders.save(next, order.revision), 'ORDER_CHANGED');
		return next;
	}

	async function snapshot(order: BTCPayOrder) {
		const path = invoices + '/' + identifier(order.invoiceId) + '?includePaymentMethods=true';
		const { invoice, checkoutLink } = checkInvoice(await request(path), order, storeId, origin);
		const methods = invoiceMethods(invoice.paymentMethods);
		return { checkoutLink, methods, state: paymentState(order, invoice, methods) };
	}

	function offered(current: Awaited<ReturnType<typeof snapshot>>, methodId: string) {
		const option = current.methods.find((m) => m.methodId === methodId);
		ensure(option?.currency && routes.has(methodId), 'METHOD_NOT_OFFERED');
		return option;
	}

	async function view(order: BTCPayOrder, selected?: string): Promise<BTCPayCheckout> {
		const base = { version: 2 as const, ...termsFor(order) };
		if (order.observed === 'review' && !order.invoiceId) return { ...base, state: 'review' };
		ensure(order.invoiceId && order.expiresAt, 'CREATE_UNRESOLVED');
		let current = await snapshot(order);
		if (selected && !current.state && !offered(current, selected).activated) {
			await request(
				invoices + '/' + order.invoiceId + '/payment-methods/' + selected + '/activate',
				undefined,
				'POST',
			);
			current = await snapshot(order);
		}
		if (current.state) {
			if (order.observed !== current.state) await save(order, { observed: current.state });
			return { ...base, state: current.state };
		}
		const methodId = selected ?? order.methodId;
		if (methodId) {
			ensure(offered(current, methodId).activated, 'UNAVAILABLE_METHOD');
			if (order.methodId !== methodId) await save(order, { methodId });
			return {
				...base,
				state: 'pay',
				payment: { methodId, url: current.checkoutLink, expiresAt: order.expiresAt },
			};
		}
		const methods = current.methods.flatMap(({ methodId, currency }) => {
			const route = routes.get(methodId);
			return route && currency ? [{ ...route, currency }] : [];
		});
		return methods.length ? { ...base, state: 'choose', methods } : { ...base, state: 'review' };
	}

	async function bind(order: BTCPayOrder, data: unknown) {
		const { id, expiresAt } = checkInvoice(data, order, storeId, origin);
		return view(await save(order, { invoiceId: id, expiresAt }));
	}

	async function recover(orderId: string) {
		const order = await load(orderId);
		ensure(!order.createRefused, 'CREATE_REFUSED');
		if (order.invoiceId || order.observed === 'review') return view(order);
		const matches = list(
			await request(invoices + '?orderId=' + order.orderId + '&includeArchived=true'),
		);
		ensure(matches.length === 1, 'CREATE_UNRESOLVED');
		return bind(order, matches[0]);
	}

	async function create(terms: BTCPayTerms) {
		const order = { ...termsFor(terms), scope, revision: 0 };
		if (!(await orders.save(order, null))) {
			const existing = await load(order.orderId);
			ensure(
				existing.orderToken === order.orderToken &&
					existing.currency === order.currency &&
					existing.amount === order.amount,
				'ORDER_MISMATCH',
			);
			return recover(order.orderId);
		}
		const body = {
			amount: order.amount,
			currency: order.currency,
			metadata: { orderId: order.orderId },
			checkout: {
				paymentMethods: [...routes.keys()],
				paymentTolerance: 0,
				redirectAutomatically: false,
			},
		};
		let data: unknown;
		try {
			data = await request(invoices, body);
		} catch (error) {
			if (error instanceof InvoiceRefused) {
				await save(order, { createRefused: true, observed: 'review' });
				throw error;
			}
			return recover(order.orderId);
		}
		return bind(order, data);
	}

	async function authorized(orderId: string, token: string) {
		const order = await load(orderId);
		ensure(order.orderToken === identifier(token), 'ORDER_MISMATCH');
		return order;
	}

	async function boundOrder(orderId: string, invoiceId: string) {
		const order = await load(orderId);
		ensure(order.invoiceId === identifier(invoiceId), 'INVOICE_MISMATCH');
		return order;
	}

	async function holdForReview(orderId: string, invoiceId: string) {
		for (let attempt = 0; attempt < 3; attempt++) {
			const order = await boundOrder(orderId, invoiceId);
			if (order.observed === 'review') return;
			const next = { ...order, observed: 'review' as const, revision: order.revision + 1 };
			if (await orders.save(next, order.revision)) return;
		}
		throw new Error('coin-moebius/btcpayserver: ORDER_CHANGED');
	}

	async function recheck(orderId: string, invoiceId: string) {
		const order = await boundOrder(orderId, invoiceId);
		const { state, amount, currency } = await view(order);
		if (state !== 'settled') return { state, amount, currency };
		const latest = await boundOrder(orderId, invoiceId);
		if (latest.observed !== 'settled') return { state: 'review' as const, amount, currency };
		const { methods } = await snapshot(latest);
		return { state, amount, currency, paid: paidWith(methods) };
	}

	return {
		create,
		recover,
		holdForReview,
		recheck,
		storeId,
		async status(orderId: string, token: string) {
			return view(await authorized(orderId, token));
		},
		async selectMethod(orderId: string, token: string, methodId: string) {
			return view(await authorized(orderId, token), identifier(methodId));
		},
	};
}
