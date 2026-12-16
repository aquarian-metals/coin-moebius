import { decimal, ensure, identifier, record, units } from './contract.js';
import { list } from './transport.js';

export interface BTCPayTerms {
	orderId: string;
	orderToken: string;
	amount: string;
	currency: string;
}

export interface BTCPayPaid {
	methodId: string;
	currency: string;
	amount: string;
}

export interface BTCPayOrder extends BTCPayTerms {
	scope: string;
	revision: number;
	createRefused?: boolean;
	invoiceId?: string;
	checkoutLink?: string;
	expiresAt?: number;
	methodId?: string;
	observed?: 'checking' | 'review' | 'expired' | 'settled';
}

export interface BTCPayOrders {
	load(orderId: string): Promise<BTCPayOrder | null>;
	save(order: BTCPayOrder, expectedRevision: number | null): Promise<boolean>;
}

export function checkInvoice(input: unknown, order: BTCPayOrder, storeId: string, origin: string) {
	const invoice = record(input);
	const id = identifier(invoice.id);
	ensure(
		invoice.storeId === storeId &&
			(!order.invoiceId || id === order.invoiceId) &&
			record(invoice.metadata).orderId === order.orderId &&
			invoice.currency === order.currency &&
			units(invoice.amount) === units(order.amount),
		'INVOICE_MISMATCH',
	);
	ensure(invoice.type === 'Standard', 'WRONG_INVOICE_TYPE');
	if (invoice.checkoutLink !== undefined) {
		ensure(
			typeof invoice.checkoutLink === 'string' &&
				invoice.checkoutLink.startsWith(origin + '/') &&
				new URL(invoice.checkoutLink).origin === origin,
			'WRONG_CHECKOUT_ORIGIN',
		);
	}
	const checkoutLink = origin + '/i/' + id;
	const expiresAt =
		typeof invoice.expirationTime === 'number' ? invoice.expirationTime * 1000 : NaN;
	ensure(
		Number.isSafeInteger(expiresAt) &&
			expiresAt > 0 &&
			(!order.expiresAt || expiresAt === order.expiresAt),
		'INVALID_EXPIRY',
	);
	return { invoice, id, expiresAt, checkoutLink };
}

export function invoiceMethods(input: unknown) {
	const ids = new Set<string>();
	return list(input).map((raw) => {
		const methodId = identifier(raw.paymentMethodId);
		ensure(!ids.has(methodId.toUpperCase()), 'DUPLICATE_METHOD');
		ids.add(methodId.toUpperCase());
		return {
			raw,
			methodId,
			currency:
				typeof raw.currency === 'string' && /^[A-Za-z0-9]{1,24}$/.test(raw.currency)
					? raw.currency
					: undefined,
			activated: raw.activated === true,
			paid: raw.paymentMethodPaid,
			payments: list(raw.payments, 1000),
		};
	});
}

export type InvoiceMethod = ReturnType<typeof invoiceMethods>[number];

function received(method: InvoiceMethod) {
	return method.payments.length > 0 || (method.paid !== undefined && units(method.paid) > 0n);
}

export function paidWith(methods: InvoiceMethod[]): BTCPayPaid | undefined {
	const paid = methods.filter(received);
	if (paid.length !== 1) return;
	const [{ methodId, currency, paid: amount }] = paid;
	if (currency === undefined || amount === undefined || units(amount) === 0n) return;
	return { methodId, currency, amount: decimal(amount) };
}

export function paymentState(
	order: BTCPayOrder,
	invoice: Record<string, unknown>,
	methods: InvoiceMethod[],
): BTCPayOrder['observed'] {
	const { status, additionalStatus } = invoice;
	const hasFunds =
		methods.some(received) ||
		(invoice.paidAmount !== undefined && units(invoice.paidAmount) > 0n) ||
		methods.some((m) => m.raw.totalPaid !== undefined && units(m.raw.totalPaid) > 0n);
	const open = order.expiresAt !== undefined && order.expiresAt > Date.now();
	const partial =
		status === 'New' && additionalStatus === 'PaidPartial' && open && order.observed !== 'settled';
	if (invoice.archived || (additionalStatus !== 'None' && !partial) || order.observed === 'review')
		return 'review';
	if (partial) return 'checking';
	if (status === 'Settled')
		return order.observed === 'expired' ||
			!hasFunds ||
			invoice.paidAmount === undefined ||
			units(invoice.paidAmount) !== units(order.amount)
			? 'review'
			: 'settled';
	if (order.observed === 'settled' || status === 'Invalid') return 'review';
	if (status === 'Processing') return 'checking';
	if (status === 'Expired' || (order.expiresAt !== undefined && !open))
		return hasFunds || order.observed === 'checking' ? 'review' : 'expired';
	if (status !== 'New' || hasFunds || order.observed) return 'review';
	return undefined;
}
