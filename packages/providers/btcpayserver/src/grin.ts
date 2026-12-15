import { ensure, identifier, record, units } from './contract.js';

export interface GrinExchangeOptions {
	pluginVersion: '1.3.5';
	network: 'mainnet' | 'testnet';
	request: (path: string, body?: unknown) => Promise<unknown>;
	storeId: string;
	invoiceId: string;
	amount: string;
	expiresAt: number;
	additionalData: unknown;
	minConfirmations: number;
	validateReply: (reply: {
		issuedSlatepack: string;
		responseSlatepack: string;
		txSlateId: string;
		amountNanogrin: bigint;
		storeId: string;
		invoiceId: string;
		grinInvoiceId: string;
		slatepackAddress: string;
	}) => boolean | Promise<boolean>;
}

type GrinObservation =
	| { state: 'reply'; issuedSlatepack: string }
	| { state: 'expired' | 'checking' }
	| { state: 'confirmed'; paymentId: string; confirmations: number };

const MAX_SLATEPACK_LENGTH = 1_000_000;
const NANOGRIN_SCALE = 9;

function slatepack(value: unknown) {
	ensure(typeof value === 'string' && value.length <= MAX_SLATEPACK_LENGTH, 'INVALID_SLATEPACK');
	const framed = value.replace(/[> \r\n\t]/g, '');
	ensure(
		/^BEGINSLATEPACK\.[1-9A-HJ-NP-Za-km-z]+\.ENDSLATEPACK\.$/.test(framed),
		'INVALID_SLATEPACK',
	);
	return { value, framed };
}

export function createGrinExchange(options: GrinExchangeOptions) {
	const { request, validateReply, minConfirmations, expiresAt, network } = options;
	ensure(
		options.pluginVersion === '1.3.5' && (network === 'mainnet' || network === 'testnet'),
		'UNSUPPORTED_GRIN_PROFILE',
	);
	ensure(
		typeof request === 'function' && typeof validateReply === 'function',
		'GRIN_VALIDATOR_REQUIRED',
	);
	ensure(
		Number.isSafeInteger(expiresAt) &&
			expiresAt > 0 &&
			Number.isSafeInteger(minConfirmations) &&
			minConfirmations > 0,
		'INVALID_GRIN_POLICY',
	);
	const storeId = identifier(options.storeId);
	const invoiceId = identifier(options.invoiceId);
	const data = record(options.additionalData);
	const grinInvoiceId = identifier(data.grinInvoiceId);
	const txSlateId = identifier(data.txSlateId);
	const slatepackAddress = identifier(data.slatepackAddress);
	const { value: issuedSlatepack, framed: issuedPayload } = slatepack(data.slatepackMessage);
	const amountNanogrin = units(options.amount, NANOGRIN_SCALE);
	const amount = data.amountNanogrin;
	ensure(
		/^[a-f0-9]{12}$/.test(grinInvoiceId) &&
			/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(txSlateId) &&
			/^t?grin1[ac-hj-np-z02-9]{58}$/.test(slatepackAddress) &&
			slatepackAddress.startsWith(network === 'mainnet' ? 'grin1' : 'tgrin1') &&
			typeof amount === 'number' &&
			Number.isSafeInteger(amount) &&
			amount > 0 &&
			BigInt(amount) === amountNanogrin,
		'INVALID_GRIN_BINDING',
	);
	const path = `/stores/${storeId}/plugins/grin/invoices/${grinInvoiceId}`;
	let replyClosed = false;

	async function read(): Promise<GrinObservation> {
		const invoice = record(await request(path));
		const { status, confirmations } = invoice;
		ensure(
			invoice.invoiceId === grinInvoiceId &&
				invoice.storeId === storeId &&
				invoice.btcpayInvoiceId === invoiceId &&
				invoice.orderId === invoiceId &&
				invoice.txSlateId === txSlateId &&
				invoice.amountNanogrin === amount &&
				invoice.slatepackAddress === slatepackAddress &&
				invoice.issuedSlatepack === issuedSlatepack &&
				typeof confirmations === 'number' &&
				Number.isSafeInteger(confirmations) &&
				confirmations >= 0,
			'GRIN_INVOICE_MISMATCH',
		);
		if (status === 'Confirmed' || status === 'Broadcast') {
			replyClosed = true;
			return status === 'Confirmed' && confirmations >= minConfirmations
				? { state: 'confirmed', paymentId: txSlateId, confirmations }
				: { state: 'checking' };
		}
		ensure(
			status === 'Pending' || status === 'AwaitingResponse' || status === 'Expired',
			'INVALID_GRIN_STATUS',
		);
		if (status === 'Expired' || Date.now() >= expiresAt) {
			replyClosed = true;
			return { state: 'expired' };
		}
		ensure(confirmations === 0, 'INVALID_GRIN_STATUS');
		return replyClosed ? { state: 'checking' } : { state: 'reply', issuedSlatepack };
	}

	async function submit(responseSlatepack: string) {
		ensure(slatepack(responseSlatepack).framed !== issuedPayload, 'INVALID_GRIN_REPLY');
		ensure(!replyClosed && Date.now() < expiresAt, 'GRIN_REPLY_CLOSED');
		let valid: boolean;
		try {
			valid = await validateReply({
				issuedSlatepack,
				responseSlatepack,
				txSlateId,
				amountNanogrin,
				storeId,
				invoiceId,
				grinInvoiceId,
				slatepackAddress,
			});
		} catch {
			throw new Error('coin-moebius/btcpayserver: GRIN_VALIDATION_FAILED');
		}
		ensure(valid === true, 'INVALID_GRIN_REPLY');
		ensure(
			(await read()).state === 'reply' && !replyClosed && Date.now() < expiresAt,
			'GRIN_REPLY_CLOSED',
		);
		replyClosed = true;
		const result = record(await request(path + '/submit', { responseSlatepack }));
		ensure(
			result.invoiceId === grinInvoiceId && result.status === 'Broadcast',
			'GRIN_SUBMISSION_UNCERTAIN',
		);
		return { state: 'checking' as const };
	}

	return { read, submit };
}
