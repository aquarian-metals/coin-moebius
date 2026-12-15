import type { PaymentProvider } from '@aquarian-metals/coin-moebius-core';
import { ensure, eventAmount, identifier, parseCheckout } from './contract.js';
import type { BTCPayCheckout, BTCPayMethod } from './contract.js';

export type { BTCPayCheckout, BTCPayInstructions, BTCPayMethod } from './contract.js';

export interface BTCPayServerProviderConfig {
	checkoutEndpoint: string;
	retryKey: string;
	routeId?: string;
	onState: (state: BTCPayCheckout) => void;
	fetcher?: typeof fetch;
}

export interface BTCPayServerProvider extends PaymentProvider {
	create(productId: string): Promise<BTCPayCheckout>;
	selectMethod(orderToken: string, methodId: string): Promise<BTCPayCheckout>;
	status(orderToken: string): Promise<BTCPayCheckout>;
}

type Action =
	| { action: 'create'; productId: string; retryKey: string; routeId?: string }
	| { action: 'select'; orderToken: string; methodId: string }
	| { action: 'status'; orderToken: string };

const REQUEST_TIMEOUT_MS = 30_000;
const PROVIDER = 'btcpayserver';

function checkoutUrl(endpoint: string): string {
	ensure(typeof endpoint === 'string' && !/[\s\\#]/.test(endpoint), 'INVALID_ENDPOINT');
	const relative = /^\/(?!\/)/.test(endpoint);
	if (relative && !globalThis.location) return endpoint;
	ensure(relative || /^https?:\/\//i.test(endpoint), 'INVALID_ENDPOINT');
	const url = new URL(endpoint, globalThis.location?.origin);
	const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
	ensure(
		(url.protocol === 'https:' || (url.protocol === 'http:' && loopback)) &&
			!url.username &&
			!url.password,
		'INVALID_ENDPOINT',
	);
	return url.href;
}

function validateUpdate(previous: BTCPayCheckout, next: BTCPayCheckout) {
	ensure(
		previous.orderId === next.orderId &&
			previous.orderToken === next.orderToken &&
			previous.amount === next.amount &&
			previous.currency === next.currency,
		'ORDER_MISMATCH',
	);
	if (previous.state === 'settled') {
		ensure(next.state === 'settled' || next.state === 'review', 'STATE_REGRESSION');
	}
	if (previous.state === 'review') ensure(next.state === 'review', 'STATE_REGRESSION');
	if (next.state === 'choose' || next.state === 'instructions') {
		ensure(previous.state === 'choose' || previous.state === 'instructions', 'STATE_REGRESSION');
	}
}

function checkMethod(expected: BTCPayMethod, actual: BTCPayMethod) {
	ensure(
		expected.methodId === actual.methodId &&
			expected.currency === actual.currency &&
			expected.network === actual.network &&
			expected.assetId === actual.assetId,
		'METHOD_MISMATCH',
	);
}

export function createBTCPayServerProvider(
	config: BTCPayServerProviderConfig,
): BTCPayServerProvider {
	const { onState, fetcher = globalThis.fetch.bind(globalThis) } = config;
	ensure(typeof onState === 'function', 'MISSING_RENDERER');
	const endpoint = checkoutUrl(config.checkoutEndpoint);
	const retryKey = identifier(config.retryKey);
	const routeId = config.routeId === undefined ? undefined : identifier(config.routeId);
	const quotes = new Map<string, string>();
	let product: string | undefined;
	let order: BTCPayCheckout | undefined;
	let methods: BTCPayMethod[] = [];
	let uncertainSelection: BTCPayMethod | undefined;
	let busy = false;

	async function request(action: Action, selection?: BTCPayMethod) {
		let response: Response;
		try {
			response = await fetcher(endpoint, {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ version: 1, ...action }),
				cache: 'no-store',
				referrerPolicy: 'no-referrer',
				redirect: 'error',
				signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
			});
		} catch {
			if (selection) uncertainSelection = selection;
			throw new Error('coin-moebius/btcpayserver: CHECKOUT_UNAVAILABLE');
		}
		try {
			ensure(response.ok && !response.redirected);
			return (await response.json()) as unknown;
		} catch {
			if (selection && response.ok && !response.redirected) uncertainSelection = selection;
			throw new Error('coin-moebius/btcpayserver: CHECKOUT_UNAVAILABLE');
		}
	}

	async function update(action: Action): Promise<BTCPayCheckout> {
		ensure(!busy, 'CHECKOUT_BUSY');
		if (action.action === 'create') {
			product = action.productId;
		} else {
			ensure(order ? order.orderToken === action.orderToken : !product, 'ORDER_MISMATCH');
		}
		const selected =
			action.action === 'select' ? methods.find((m) => m.methodId === action.methodId) : undefined;
		if (action.action === 'select') {
			ensure(selected, 'METHOD_UNAVAILABLE');
			ensure(
				!uncertainSelection || uncertainSelection.methodId === selected.methodId,
				'CHECK_STATUS_FIRST',
			);
		}
		busy = true;
		try {
			const next = parseCheckout(await request(action, selected));
			if (action.action !== 'create')
				ensure(next.orderToken === action.orderToken, 'ORDER_MISMATCH');
			if (order) validateUpdate(order, next);
			if (next.state === 'instructions') {
				const previous = order?.state === 'instructions' ? order.instructions : undefined;
				const expected =
					selected ??
					(previous?.methodId === next.instructions.methodId ? previous : uncertainSelection);
				if (expected) checkMethod(expected, next.instructions);
				else ensure(!order, 'METHOD_MISMATCH');
				const methodId = next.instructions.methodId.toUpperCase();
				const quote = JSON.stringify(next.instructions);
				const original = quotes.get(methodId);
				if (original === undefined) quotes.set(methodId, quote);
				else ensure(quote === original, 'QUOTE_CHANGED');
			}
			if (next.state === 'choose') methods = next.methods;
			else if (next.state !== 'instructions') methods = [];
			uncertainSelection = undefined;
			order = next;
		} finally {
			busy = false;
		}
		onState(structuredClone(order));
		return structuredClone(order);
	}

	async function create(productId: string) {
		identifier(productId);
		ensure(product === productId || (!product && !order), 'ORDER_MISMATCH');
		if (order) return update({ action: 'status', orderToken: order.orderToken });
		return update({ action: 'create', productId, retryKey, routeId });
	}

	return {
		id: PROVIDER,
		name: 'BTCPay Server',
		create,
		async selectMethod(orderToken, methodId) {
			return update({
				action: 'select',
				orderToken: identifier(orderToken),
				methodId: identifier(methodId),
			});
		},
		async status(orderToken) {
			return update({ action: 'status', orderToken: identifier(orderToken) });
		},
		async initiate(options, callbacks) {
			try {
				const result = await create(options.productId);
				if (result.state === 'settled' || result.state === 'expired') return;
				callbacks.onPending?.({
					status: 'pending',
					provider: PROVIDER,
					paymentId: result.orderId,
					amount: eventAmount(result.amount),
					currency: result.currency,
					metadata: { exactAmount: result.amount },
					timestamp: Date.now(),
				});
			} catch (error) {
				callbacks.onError(
					error instanceof Error ? error : new Error('coin-moebius/btcpayserver: CHECKOUT_FAILED'),
				);
			}
		},
	};
}
