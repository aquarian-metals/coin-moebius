import {
	bytesToHex,
	hmacSign,
	timingSafeStringEqual,
	type WebhookEvent,
} from '@aquarian-metals/coin-moebius-core';
import type { BTCPayServer } from './checkout.js';
import { ensure, eventAmount, identifier, record } from './contract.js';

export interface BTCPayServerVerifierConfig {
	server: BTCPayServer;
	webhookSecret: string;
	webhookId: string;
}

const maxWebhookBytes = 1024 * 1024;
const invoiceEvents = new Set([
	'InvoiceCreated',
	'InvoiceReceivedPayment',
	'InvoiceProcessing',
	'InvoicePaymentSettled',
	'InvoiceSettled',
	'InvoiceInvalid',
	'InvoiceExpired',
	'InvoiceExpiredPaidPartial',
	'InvoicePaidAfterExpiration',
	'InvoiceRefund',
]);

function signatureOf(headers: unknown) {
	if (headers instanceof Headers) return headers.get('btcpay-sig');
	const entries = Object.entries(record(headers)).filter(
		([key]) => key.toLowerCase() === 'btcpay-sig',
	);
	return entries.length === 1 ? entries[0][1] : null;
}

export function createBTCPayServerVerifier(config: BTCPayServerVerifierConfig) {
	const { server, webhookId, webhookSecret } = config;
	return {
		async verify(rawBody: unknown, headers?: unknown): Promise<WebhookEvent | null> {
			ensure(typeof webhookSecret === 'string' && webhookSecret.trim(), 'webhookSecret required');
			const signature = signatureOf(headers);
			ensure(
				typeof signature === 'string' && /^sha256=[a-fA-F0-9]{64}$/.test(signature),
				'INVALID_SIGNATURE',
			);
			ensure(typeof rawBody === 'string' || rawBody instanceof Uint8Array, 'RAW_BODY_REQUIRED');
			ensure(rawBody.length > 0 && rawBody.length <= maxWebhookBytes, 'INVALID_BODY_SIZE');
			const bytes =
				typeof rawBody === 'string' ? new TextEncoder().encode(rawBody) : new Uint8Array(rawBody);
			ensure(bytes.byteLength <= maxWebhookBytes, 'INVALID_BODY_SIZE');
			const expected = 'sha256=' + bytesToHex(await hmacSign('SHA-256', webhookSecret, bytes));
			ensure(timingSafeStringEqual(expected, signature.toLowerCase()), 'INVALID_SIGNATURE');
			let value: unknown;
			try {
				value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) as unknown;
			} catch {
				throw new Error('coin-moebius/btcpayserver: INVALID_EVENT');
			}
			const event = record(value);
			ensure(event.storeId === server.storeId, 'WRONG_STORE');
			ensure(event.webhookId === identifier(webhookId), 'WRONG_WEBHOOK');
			const recognized = typeof event.type === 'string' && invoiceEvents.has(event.type);
			const hold =
				event.type === 'InvoiceRefund' || event.manuallyMarked === true || event.overPaid === true;
			if (!recognized && !hold) return null;
			const invoiceId = identifier(event.invoiceId);
			const orderId = identifier(record(event.metadata).orderId);
			if (hold) await server.holdForReview(orderId, invoiceId);
			if (!recognized) return null;
			const deliveryId = identifier(event.deliveryId);
			const originalDeliveryId = identifier(event.originalDeliveryId ?? deliveryId);
			const { state, amount, currency, paid } = await server.recheck(orderId, invoiceId);
			return {
				kind: 'payment',
				provider: 'btcpayserver',
				paymentId: orderId,
				status: state === 'settled' ? 'success' : state === 'expired' ? 'failed' : 'pending',
				amount: eventAmount(amount),
				currency,
				timestamp: Date.now(),
				metadata: {
					orderId,
					invoiceId,
					deliveryId,
					originalDeliveryId,
					exactAmount: amount,
					state,
					...(paid && {
						methodId: paid.methodId,
						payCurrency: paid.currency,
						payAmount: paid.amount,
					}),
				},
			};
		},
	};
}
