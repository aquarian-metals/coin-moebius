import { signedNotice } from './beam.js';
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
	pirateOrderId?: string;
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
			const beam = server.profile === 'beam';
			if (!beam) ensure(event.webhookId === identifier(webhookId), 'WRONG_WEBHOOK');
			const recognized = typeof event.type === 'string' && invoiceEvents.has(event.type);
			const hold =
				event.type === 'InvoiceRefund' || event.manuallyMarked === true || event.overPaid === true;
			if (!recognized && !hold) return null;
			const invoiceId = identifier(event.invoiceId);
			const pirate = server.profile === 'pirate' && event.metadata === undefined;
			const orderId = identifier(
				beam ? event.orderId : pirate ? config.pirateOrderId : record(event.metadata).orderId,
			);
			if (pirate && event.orderId !== undefined)
				ensure(event.orderId === orderId, 'ORDER_MISMATCH');
			if (beam && event.metadata !== undefined)
				ensure(record(event.metadata).orderId === orderId, 'ORDER_MISMATCH');
			if (hold) await server.holdForReview(orderId, invoiceId);
			if (!recognized) return null;
			const deliveryId = beam
				? bytesToHex(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)))
				: identifier(event.deliveryId);
			const originalDeliveryId = beam
				? deliveryId
				: identifier(event.originalDeliveryId ?? deliveryId);
			const { state, amount, currency, quote } = await server.recheck(orderId, invoiceId, {
				[signedNotice]: event,
			});
			const holdBeam =
				beam &&
				(!server.verifyBeam ||
					(server.verifyBeamInvoices && event.metadata !== undefined) ||
					state !== 'settled' ||
					event.type !== 'InvoiceSettled' ||
					event.status !== 'Settled' ||
					event.currency !== currency ||
					event.amount !== Number(amount));
			const status = holdBeam
				? 'pending'
				: state === 'settled'
					? 'success'
					: state === 'expired'
						? 'failed'
						: 'pending';
			return {
				kind: 'payment',
				provider: 'btcpayserver',
				paymentId: orderId,
				status,
				amount: eventAmount(amount),
				currency,
				timestamp: Date.now(),
				metadata: {
					orderId,
					invoiceId,
					deliveryId,
					originalDeliveryId,
					exactAmount: amount,
					state: holdBeam ? 'review' : state,
					...(quote && {
						methodId: quote.methodId,
						payCurrency: quote.currency,
						payAmount: quote.amount,
						network: quote.network,
						assetId: quote.assetId,
					}),
				},
			};
		},
	};
}
