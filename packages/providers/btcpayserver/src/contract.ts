export interface BTCPayMethod {
	methodId: string;
	currency: string;
	network: string;
	assetId?: string;
}

export type BTCPayRoute = Omit<BTCPayMethod, 'currency'>;

export interface BTCPayPayment {
	methodId: string;
	url: string;
	expiresAt: number;
}

export type BTCPayCheckout = {
	version: 2;
	orderId: string;
	orderToken: string;
	amount: string;
	currency: string;
} & (
	| { state: 'choose'; methods: BTCPayMethod[] }
	| { state: 'pay'; payment: BTCPayPayment }
	| { state: 'checking' | 'review' | 'expired' | 'settled' }
);

export function ensure(condition: unknown, code = 'INVALID_RESPONSE'): asserts condition {
	if (!condition) throw new Error('coin-moebius/btcpayserver: ' + code);
}

export function record(value: unknown): Record<string, unknown> {
	ensure(value && typeof value === 'object' && !Array.isArray(value));
	return value as Record<string, unknown>;
}

export function identifier(value: unknown): string {
	ensure(typeof value === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(value), 'INVALID_ID');
	return value;
}

export function currencyCode(value: unknown): string {
	ensure(typeof value === 'string' && /^[A-Za-z0-9]{1,24}$/.test(value), 'INVALID_CURRENCY');
	return value;
}

export function decimal(value: unknown, allowZero = false): string {
	ensure(
		typeof value === 'string' &&
			/^(?:0|[1-9]\d{0,28})(?:\.\d{1,30})?$/.test(value) &&
			(allowZero || /[1-9]/.test(value)),
		'INVALID_AMOUNT',
	);
	return value;
}

export function units(value: unknown): bigint {
	const [whole, fraction = ''] = decimal(value, true).split('.');
	return BigInt(whole + fraction.padEnd(30, '0'));
}

export function eventAmount(value: string): number {
	const amount = Number(decimal(value));
	ensure(amount <= Number.MAX_SAFE_INTEGER, 'PRICE_PRECISION_LOSS');
	const [digits, exponent = '0'] = String(amount).split('e');
	ensure(units(digits) === units(value) * 10n ** -BigInt(exponent), 'PRICE_PRECISION_LOSS');
	return amount;
}

export function routeInfo(value: unknown): BTCPayRoute {
	const { methodId, network, assetId } = record(value);
	ensure(typeof network === 'string' && /^[\w][\w. -]{0,63}$/.test(network), 'INVALID_NETWORK');
	const route: BTCPayRoute = { methodId: identifier(methodId), network };
	if (assetId !== undefined) {
		ensure(typeof assetId === 'string' && /^[\w.:-]{1,192}$/.test(assetId), 'INVALID_ASSET');
		route.assetId = assetId;
	}
	return route;
}

export function methodInfo(value: unknown): BTCPayMethod {
	const { methodId, network, assetId } = routeInfo(value);
	const method: BTCPayMethod = {
		methodId,
		currency: currencyCode(record(value).currency),
		network,
	};
	if (assetId !== undefined) method.assetId = assetId;
	return method;
}

export function paymentInfo(value: unknown): BTCPayPayment {
	const { methodId, url, expiresAt } = record(value);
	ensure(typeof url === 'string' && url.length <= 512, 'INVALID_CHECKOUT_LINK');
	let link: URL;
	try {
		link = new URL(url);
	} catch {
		throw new Error('coin-moebius/btcpayserver: INVALID_CHECKOUT_LINK');
	}
	const loopback = link.protocol === 'http:' && link.hostname === '127.0.0.1';
	ensure(
		(link.protocol === 'https:' || loopback) &&
			!link.username &&
			!link.password &&
			/^\/i\/[a-zA-Z0-9_-]{1,128}$/.test(link.pathname) &&
			link.origin + link.pathname === url,
		'INVALID_CHECKOUT_LINK',
	);
	ensure(Number.isSafeInteger(expiresAt) && (expiresAt as number) > 0, 'INVALID_EXPIRY');
	return { methodId: identifier(methodId), url, expiresAt: expiresAt as number };
}

export function paymentFrameUrl(payment: BTCPayPayment): string {
	const { methodId, url } = paymentInfo(payment);
	return url + '?view=modal&paymentMethodId=' + encodeURIComponent(methodId);
}

export function parseCheckout(value: unknown): BTCPayCheckout {
	const data = record(value);
	ensure(data.version === 2, 'UNSUPPORTED_VERSION');
	const base = {
		version: 2 as const,
		orderToken: identifier(data.orderToken),
		orderId: identifier(data.orderId),
		amount: decimal(data.amount),
		currency: currencyCode(data.currency),
	};
	eventAmount(base.amount);
	const state = data.state;
	if (state === 'choose') {
		ensure(
			Array.isArray(data.methods) && data.methods.length > 0 && data.methods.length <= 100,
			'INVALID_METHODS',
		);
		const methods = data.methods.map(methodInfo);
		ensure(
			new Set(methods.map((m) => m.methodId.toUpperCase())).size === methods.length,
			'DUPLICATE_METHOD',
		);
		return { ...base, state, methods };
	}
	if (state === 'pay') return { ...base, state, payment: paymentInfo(data.payment) };
	ensure(
		state === 'checking' || state === 'settled' || state === 'expired' || state === 'review',
		'INVALID_STATE',
	);
	return { ...base, state };
}
