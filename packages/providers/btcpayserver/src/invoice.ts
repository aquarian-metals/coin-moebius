import type { BTCPayInstructions, BTCPayMethod } from './contract.js';
import {
	decimal,
	ensure,
	identifier,
	instructionsFor,
	methodInfo,
	record,
	units,
	walletLink,
} from './contract.js';
import { list } from './transport.js';

export type BTCPayProfile = 'greenfield' | 'pirate' | 'beam';

export interface BTCPayTerms {
	orderId: string;
	orderToken: string;
	amount: string;
	currency: string;
}

type QuoteCheck =
	| boolean
	| { memo: string; reference?: never }
	| { reference: string; memo?: never };

function verifiedDetails(result: QuoteCheck) {
	if (result === true) return { memo: undefined, reference: undefined };
	if (!result || typeof result !== 'object') return;
	const { memo, reference } = result;
	if (typeof memo === 'string' && reference === undefined) return { memo, reference };
	if (typeof reference === 'string' && memo === undefined) return { memo, reference };
	return;
}

export interface BTCPayRoute extends BTCPayMethod {
	scale: number;
	checkQuote: (quote: {
		terms: Readonly<BTCPayTerms>;
		invoiceId: string;
		amount: string;
		destination: string;
		expiresAt: number;
		method: Readonly<Record<string, unknown>>;
	}) => QuoteCheck | Promise<QuoteCheck>;
}

export interface BTCPayOrder extends BTCPayTerms {
	scope: string;
	revision: number;
	createRefused?: boolean;
	beamTransaction?: string;
	invoiceId?: string;
	expiresAt?: number;
	quote?: BTCPayInstructions;
	previousQuotes?: BTCPayInstructions[];
	observed?: 'checking' | 'review' | 'expired' | 'settled';
}

export interface BTCPayOrders {
	load(orderId: string): Promise<BTCPayOrder | null>;
	save(order: BTCPayOrder, expectedRevision: number | null): Promise<boolean>;
}

export function beamTime(timestamp: string) {
	return Date.parse(
		/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,6})?$/.test(timestamp) ? timestamp + 'Z' : timestamp,
	);
}

export function checkInvoice(
	input: unknown,
	order: BTCPayOrder,
	profile: BTCPayProfile,
	storeId: string,
	origin: string,
	directBeam = false,
) {
	const invoice = record(input);
	const id = identifier(invoice.id);
	const beam = profile === 'beam';
	const amount =
		beam && typeof invoice.amount === 'number' ? String(invoice.amount) : invoice.amount;
	ensure(
		invoice.storeId === storeId &&
			(!order.invoiceId || id === order.invoiceId) &&
			record(invoice.metadata).orderId === order.orderId &&
			invoice.currency === order.currency &&
			units(amount) === units(order.amount),
		'INVOICE_MISMATCH',
	);
	ensure(
		beam ? invoice.orderId === order.orderId : invoice.type === 'Standard',
		'WRONG_INVOICE_TYPE',
	);
	if (!directBeam && invoice.checkoutLink !== undefined) {
		ensure(
			typeof invoice.checkoutLink === 'string' &&
				invoice.checkoutLink.startsWith(origin + '/') &&
				new URL(invoice.checkoutLink).origin === origin,
			'WRONG_CHECKOUT_ORIGIN',
		);
	}
	const expiresAt =
		beam && typeof invoice.expirationTime === 'string'
			? beamTime(invoice.expirationTime)
			: typeof invoice.expirationTime === 'number'
				? invoice.expirationTime * 1000
				: NaN;
	ensure(
		Number.isSafeInteger(expiresAt) &&
			expiresAt > 0 &&
			(!order.expiresAt || expiresAt === order.expiresAt),
		'INVALID_EXPIRY',
	);
	return { invoice, id, expiresAt };
}

export function invoiceMethods(input: unknown, profile: BTCPayProfile) {
	const ids = new Set<string>();
	return list(input).map((raw) => {
		const modern = profile === 'greenfield';
		const methodId = identifier(modern ? raw.paymentMethodId : raw.paymentMethod);
		ensure(!ids.has(methodId.toUpperCase()), 'DUPLICATE_METHOD');
		ids.add(methodId.toUpperCase());
		return {
			raw,
			methodId,
			currency: modern ? raw.currency : raw.cryptoCode,
			activated: profile === 'beam' || raw.activated === true,
			due: profile === 'beam' ? raw.amount : raw.due,
			paid: profile === 'beam' ? raw.amountPaid : raw.paymentMethodPaid,
			payments: list(raw.payments, 1000),
		};
	});
}

type InvoiceMethod = ReturnType<typeof invoiceMethods>[number];

export async function quoteFor(
	order: BTCPayOrder,
	method: InvoiceMethod,
	route: BTCPayRoute,
	profile: BTCPayProfile,
	invoice: Record<string, unknown>,
) {
	const { raw, activated, methodId } = method;
	ensure(
		order.invoiceId &&
			order.expiresAt &&
			activated &&
			method.currency === route.currency &&
			methodId === route.methodId,
		'UNAVAILABLE_METHOD',
	);
	const amount = decimal(method.due);
	ensure(
		units(raw.amount, route.scale) === units(amount, route.scale) &&
			units(method.paid) === 0n &&
			units(raw.totalPaid) === 0n,
		'INVALID_QUOTE',
	);
	const destination = raw.destination;
	ensure(typeof destination === 'string' && destination.length > 0, 'MISSING_DESTINATION');
	if (profile === 'beam') {
		ensure(
			invoice.checkoutAddress === destination &&
				units(invoice.amountDue, 8) === units(order.amount, 8) &&
				units(amount, 8) === units(order.amount, 8),
			'BEAM_QUOTE_MISMATCH',
		);
	}
	if (profile === 'pirate') {
		ensure(
			/^zs[a-z0-9]{70,150}$/.test(destination) &&
				units(raw.rate) > 0n &&
				typeof raw.paymentLink === 'string' &&
				/^pirate:/i.test(raw.paymentLink) &&
				raw.paymentLink.slice(7) === destination + '?amount=' + amount,
			'INVALID_PIRATE_QUOTE',
		);
	}
	const { orderId, orderToken, amount: price, currency } = order;
	const checked = await route.checkQuote({
		terms: { orderId, orderToken, amount: price, currency },
		invoiceId: order.invoiceId,
		amount,
		destination,
		expiresAt: order.expiresAt,
		method: raw,
	});
	const details = verifiedDetails(checked);
	ensure(details, 'UNVERIFIED_QUOTE');
	const { memo, reference } = details;
	const uri = memo === undefined ? walletLink(route, destination, amount, reference) : undefined;
	return instructionsFor({
		...methodInfo(route),
		amount,
		destination,
		expiresAt: order.expiresAt,
		memo,
		reference,
		uri,
	});
}

function matchesDestination(quote: BTCPayInstructions, value: unknown) {
	if (value === quote.destination) return true;
	return (
		(quote.methodId === 'ETH-SEPOLIA' ||
			quote.methodId === 'PAXG-SEPOLIA' ||
			quote.methodId === 'XAUT-ETHEREUM' ||
			quote.methodId === 'PAXG-ETHEREUM') &&
		/^0x[0-9a-fA-F]{40}$/.test(quote.destination) &&
		typeof value === 'string' &&
		/^0x[0-9a-fA-F]{40}$/.test(value) &&
		value.toLowerCase() === quote.destination.toLowerCase()
	);
}

function matchesPaymentDestination(
	quote: BTCPayInstructions,
	method: InvoiceMethod,
	partial: boolean,
) {
	if (matchesDestination(quote, method.raw.destination)) return true;
	return (
		!partial &&
		quote.methodId === 'XMR-CHAIN' &&
		quote.currency === 'XMR' &&
		typeof method.raw.destination === 'string' &&
		/^[1-9A-HJ-NP-Za-km-z]{95}$/.test(method.raw.destination) &&
		method.payments.length === 1 &&
		method.payments[0]?.destination === quote.destination
	);
}

function matchingPayments(
	quote: BTCPayInstructions,
	method: InvoiceMethod,
	scale: number,
	partial: boolean,
) {
	const payments = method.payments;
	const { raw } = method;
	const expected = units(quote.amount, scale);
	const received = units(method.paid, scale);
	if (
		!method.activated ||
		method.currency !== quote.currency ||
		method.methodId !== quote.methodId ||
		!matchesPaymentDestination(quote, method, partial) ||
		units(raw.amount, scale) !== expected ||
		(partial ? received <= 0n || received >= expected : received !== expected) ||
		units(raw.totalPaid, scale) !== received ||
		units(method.due, scale) !== expected - received ||
		!payments.length
	)
		return false;
	const ids = new Set<string>();
	let sum = 0n;
	for (const p of payments) {
		if (
			typeof p.id !== 'string' ||
			!p.id.trim() ||
			ids.has(p.id) ||
			(p.status !== 'Settled' && !(partial && p.status === 'Processing')) ||
			p.accounted === false ||
			(p.destination !== null &&
				p.destination !== undefined &&
				!matchesDestination(quote, p.destination)) ||
			typeof p.receivedDate !== 'number' ||
			!Number.isSafeInteger(p.receivedDate) ||
			p.receivedDate <= 0 ||
			p.receivedDate * 1000 >= quote.expiresAt
		)
			return false;
		ids.add(p.id);
		sum += units(decimal(p.value), scale);
	}
	return sum === received;
}

export async function paymentState(
	order: BTCPayOrder,
	invoice: Record<string, unknown>,
	methods: InvoiceMethod[],
	profile: BTCPayProfile,
	route?: BTCPayRoute,
): Promise<BTCPayOrder['observed']> {
	const { status, additionalStatus } = invoice;
	const paid = methods.filter((m) => m.payments.length || units(m.paid) > 0n);
	const hasFunds =
		paid.length > 0 ||
		(invoice.paidAmount !== undefined && units(invoice.paidAmount) > 0n) ||
		methods.some((m) => units(m.raw.totalPaid) > 0n);
	const partial =
		status === 'New' &&
		additionalStatus === 'PaidPartial' &&
		order.expiresAt !== undefined &&
		order.expiresAt > Date.now() &&
		order.observed !== 'settled';
	if (
		invoice.archived ||
		(profile !== 'beam' && additionalStatus !== 'None' && !partial) ||
		order.observed === 'review'
	)
		return 'review';
	if (status === 'Settled' || partial) {
		const { quote } = order;
		if (
			!quote ||
			!route ||
			profile === 'beam' ||
			paid.length !== 1 ||
			order.observed === 'expired' ||
			(!partial && profile === 'greenfield' && units(invoice.paidAmount) !== units(order.amount)) ||
			JSON.stringify(methodInfo(quote)) !== JSON.stringify(methodInfo(route)) ||
			!matchingPayments(quote, paid[0], route.scale, partial)
		)
			return 'review';
		const checked = await route.checkQuote({
			terms: {
				orderId: order.orderId,
				orderToken: order.orderToken,
				amount: order.amount,
				currency: order.currency,
			},
			invoiceId: identifier(order.invoiceId),
			amount: quote.amount,
			destination: quote.destination,
			expiresAt: quote.expiresAt,
			method: paid[0].raw,
		});
		const details = verifiedDetails(checked);
		if (!details || details.memo !== quote.memo || details.reference !== quote.reference)
			return 'review';
		return partial ? 'checking' : 'settled';
	}
	if (order.observed === 'settled' || status === 'Invalid') return 'review';
	if (status === 'Processing') return 'checking';
	if (status === 'Expired' || (order.expiresAt && order.expiresAt <= Date.now()))
		return hasFunds || order.observed === 'checking' ? 'review' : 'expired';
	if (status !== 'New' || hasFunds || order.observed) return 'review';
	return undefined;
}
