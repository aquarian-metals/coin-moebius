import { verifyBeamAccess } from './beam-access.js';
import { beamSettlement, signedNotice } from './beam.js';
import type { BTCPayCheckout, BTCPayInstructions } from './contract.js';
import {
	currencyCode,
	decimal,
	ensure,
	eventAmount,
	identifier,
	instructionsFor,
	methodInfo,
	methodScale,
	units,
} from './contract.js';
import type {
	BTCPayOrder,
	BTCPayOrders,
	BTCPayRoute,
	BTCPayTerms,
	BTCPayProfile,
} from './invoice.js';
import { checkInvoice, invoiceMethods, paymentState, quoteFor } from './invoice.js';
import { InvoiceRefused, list, transport, type BTCPayConnection } from './transport.js';

export interface BTCPayServerConfig extends BTCPayConnection {
	orders: BTCPayOrders;
	routes: BTCPayRoute[];
	profile?: BTCPayProfile;
	isolatedBeamStore?: boolean;
	verifyBeamReceipts?: boolean;
	verifyBeamInvoices?: boolean;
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
	const { origin, scope: connectionScope, request } = transport(config);
	const { orders, storeId, profile = 'greenfield' } = config;
	ensure(profile === 'greenfield' || profile === 'pirate' || profile === 'beam', 'INVALID_PROFILE');
	const direct = config.verifyBeamInvoices === true;
	ensure(
		!direct ||
			(profile === 'beam' &&
				!config.verifyBeamReceipts &&
				/^bps_[a-f0-9]{64}$/.test(config.apiKey)),
		'INVALID_BEAM_KEY',
	);
	const verifyBeam = profile === 'beam' && (direct || config.verifyBeamReceipts === true);
	const access = { ...config };
	const scope = JSON.stringify(
		verifyBeam
			? [connectionScope, profile, direct ? 'verify-invoices' : 'verify-receipts']
			: [connectionScope, profile],
	);
	const beam = profile === 'beam';
	ensure(
		!beam ||
			(config.isolatedBeamStore === true &&
				(direct ||
					config.mode === 'test' ||
					(verifyBeam && /^cmbeam1_[a-f0-9]{64}$/.test(config.apiKey)))),
		'BEAM_REQUIRES_ISOLATION',
	);
	const routes = new Map<string, BTCPayRoute>();
	for (const entry of config.routes) {
		const route = { ...entry, ...methodInfo(entry) };
		ensure(typeof route.checkQuote === 'function' && !routes.has(route.methodId), 'INVALID_ROUTE');
		units('0', route.scale);
		const expectedScale = methodScale(route);
		ensure(expectedScale === undefined || expectedScale === route.scale, 'INVALID_SCALE');
		if (beam)
			ensure(
				route.methodId === 'BEAM' &&
					(config.mode === 'test'
						? !direct || route.network === 'regtest'
						: route.network === 'mainnet') &&
					route.currency === 'BEAM' &&
					route.scale === 8,
				'INVALID_BEAM_ROUTE',
			);
		if (profile === 'pirate')
			ensure(
				route.methodId === 'ARRR' && route.currency === 'ARRR' && route.scale === 8,
				'INVALID_PIRATE_ROUTE',
			);
		ensure(
			route.currency.toUpperCase() !== 'GRIN' &&
				route.methodId.toUpperCase() !== 'GRIN-CHAIN' &&
				!route.methodId.toUpperCase().endsWith('-LNURL'),
			'EXCHANGE_REQUIRED',
		);
		routes.set(route.methodId, route);
	}
	ensure(routes.size > 0 && routes.size <= 100, 'INVALID_ROUTES');
	const invoices = '/api/v1/stores/' + storeId + '/invoices';
	const inspect = (data: unknown, order: BTCPayOrder) =>
		checkInvoice(data, order, profile, storeId, origin, direct);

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
		if (direct) await verifyBeamAccess(access);
		const path = invoices + '/' + identifier(order.invoiceId);
		const modern = profile === 'greenfield';
		const { invoice } = inspect(
			await request(path + (modern ? '?includePaymentMethods=true' : '')),
			order,
		);
		const methods = invoiceMethods(
			modern ? invoice.paymentMethods : await request(path + '/payment-methods'),
			profile,
		);
		const state =
			verifyBeam && invoice.status === 'Settled'
				? await beamSettlement(
						order,
						invoice,
						methods.map((m) => m.raw),
						direct
							? undefined
							: () =>
									request(
										'/api/v1/stores/' +
											storeId +
											'/payment-methods/BEAM/wallet/transactions?count=200',
									),
					)
				: await paymentState(
						order,
						invoice,
						methods,
						profile,
						order.quote && routes.get(order.quote.methodId),
					);
		return { invoice, methods, state };
	}

	async function view(
		order: BTCPayOrder,
		selected?: string,
		beamNotice = false,
	): Promise<BTCPayCheckout> {
		const base = { version: 1 as const, ...termsFor(order) };
		if (order.observed === 'review' && !order.invoiceId) return { ...base, state: 'review' };
		ensure(order.invoiceId, 'CREATE_UNRESOLVED');
		let current = await snapshot(order);
		const selectedMethod = () => current.methods.find((m) => m.methodId === selected);
		if (selected && !current.state) {
			const option = selectedMethod();
			const route = routes.get(selected);
			ensure(option && route && option.currency === route.currency, 'METHOD_NOT_OFFERED');
			if (!option.activated) {
				ensure(option.raw.activated === false && !beam, 'UNAVAILABLE_METHOD');
				await request(
					invoices + '/' + order.invoiceId + '/payment-methods/' + selected + '/activate',
					undefined,
					'POST',
				);
				current = await snapshot(order);
			}
		}
		if (current.state) {
			if (direct && current.state === 'settled' && !order.beamTransaction) {
				if (!beamNotice) return { ...base, state: 'checking' };
				const beamTransaction = identifier(list(current.invoice.payments)[0]?.txId);
				await save(order, { observed: 'settled', beamTransaction });
			} else if (order.observed !== current.state) await save(order, { observed: current.state });
			return { ...base, state: current.state };
		}
		const choice = selected ?? order.quote?.methodId;
		if (choice) {
			const route = routes.get(choice);
			const method = current.methods.find((m) => m.methodId === choice);
			ensure(route && method, 'METHOD_NOT_OFFERED');
			const instructions = await quoteFor(order, method, route, profile, current.invoice);
			const previous = order.previousQuotes ?? [];
			const quote =
				order.quote?.methodId === choice
					? order.quote
					: previous.find((saved) => saved.methodId === choice);
			if (quote) {
				ensure(
					instructions.destination === quote.destination &&
						instructions.network === quote.network &&
						instructions.currency === quote.currency &&
						instructions.assetId === quote.assetId &&
						instructions.memo === quote.memo &&
						instructions.reference === quote.reference &&
						instructions.expiresAt === quote.expiresAt &&
						units(instructions.amount) === units(quote.amount),
					'QUOTE_CHANGED',
				);
			}
			const pinned = quote ? instructionsFor(quote) : instructions;
			if (order.quote?.methodId !== choice) {
				const previousQuotes = previous.filter((saved) => saved.methodId !== choice);
				if (order.quote) previousQuotes.push(order.quote);
				await save(order, { quote: pinned, previousQuotes });
			}
			return { ...base, state: 'instructions', instructions: pinned };
		}
		const methods = current.methods.flatMap((m) => {
			const route = routes.get(m.methodId);
			return route && m.currency === route.currency && (m.activated || m.raw.activated === false)
				? [methodInfo(route)]
				: [];
		});
		return methods.length ? { ...base, state: 'choose', methods } : { ...base, state: 'review' };
	}

	async function bind(order: BTCPayOrder, data: unknown) {
		const { id, expiresAt } = inspect(data, order);
		return view(await save(order, { invoiceId: id, expiresAt }));
	}

	async function recover(orderId: string) {
		const order = await load(orderId);
		ensure(!order.createRefused, 'CREATE_REFUSED');
		if (order.invoiceId || order.observed === 'review') return view(order);
		if (direct) await verifyBeamAccess(access);
		const matches = list(
			await request(invoices + '?orderId=' + order.orderId + '&includeArchived=true'),
		);
		ensure(matches.length === 1, 'CREATE_UNRESOLVED');
		return bind(order, matches[0]);
	}

	async function create(terms: BTCPayTerms) {
		const order = { ...termsFor(terms), scope, revision: 0 };
		if (beam) {
			ensure(order.currency === 'BEAM', 'BEAM_QUOTE_REQUIRED');
			const upstreamGroth = Math.trunc(Number(order.amount) * 100_000_000);
			ensure(
				Number.isSafeInteger(upstreamGroth) && BigInt(upstreamGroth) === units(order.amount, 8),
				'BEAM_PRECISION_LOSS',
			);
		}
		if (direct) await verifyBeamAccess(access);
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
			...(beam && { orderId: order.orderId }),
			checkout: {
				...(profile === 'greenfield' && { paymentMethods: [...routes.keys()] }),
				paymentTolerance: 0,
				redirectAutomatically: false,
				...(!direct && profile !== 'greenfield' && { speedPolicy: 'MediumSpeed' }),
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

	async function recheck(
		orderId: string,
		invoiceId: string,
		verified?: { [signedNotice]: Record<string, unknown> },
	) {
		const notice = verified?.[signedNotice];
		const order = await boundOrder(orderId, invoiceId);
		const beamNotice =
			direct &&
			notice?.type === 'InvoiceSettled' &&
			notice.status === 'Settled' &&
			notice.metadata === undefined &&
			notice.currency === order.currency &&
			notice.amount === Number(order.amount);
		const { state, amount, currency } = await view(order, undefined, beamNotice);
		const quote: BTCPayInstructions | undefined = order.quote;
		if (state === 'settled') {
			const latest = await boundOrder(orderId, invoiceId);
			if (latest.observed !== 'settled')
				return { state: 'review' as const, amount, currency, quote };
		}
		return { state, amount, currency, quote };
	}

	return {
		verifyBeam,
		verifyBeamInvoices: direct,
		create,
		recover,
		holdForReview,
		recheck,
		storeId,
		profile,
		async status(orderId: string, token: string) {
			return view(await authorized(orderId, token));
		},
		async selectMethod(orderId: string, token: string, methodId: string) {
			return view(await authorized(orderId, token), identifier(methodId));
		},
		async inventory(orderId: string, token: string) {
			const order = await authorized(orderId, token);
			const { methods } = await snapshot(order);
			return methods.map(({ methodId, currency, activated }) => ({
				methodId,
				currency: typeof currency === 'string' ? currencyCode(currency) : null,
				activated,
				configured: routes.get(methodId)?.currency === currency && routes.has(methodId),
			}));
		},
	};
}
