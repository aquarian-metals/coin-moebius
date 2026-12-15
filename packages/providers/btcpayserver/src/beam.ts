import { record, units } from './contract.js';
import { beamTime, type BTCPayOrder } from './invoice.js';
import { list } from './transport.js';

export const signedNotice = Symbol('signedNotice');

function amount(value: unknown) {
	return units(typeof value === 'number' ? String(value) : value, 8);
}

export async function beamSettlement(
	order: BTCPayOrder,
	invoice: Record<string, unknown>,
	methods: Record<string, unknown>[],
	readWallet: (() => Promise<unknown>) | undefined,
): Promise<'review' | 'checking' | 'settled'> {
	const quote = order.quote;
	const method = methods[0];
	if (
		quote?.methodId !== 'BEAM' ||
		order.observed === 'expired' ||
		order.observed === 'review' ||
		invoice.archived ||
		invoice.status !== 'Settled' ||
		invoice.checkoutAddress !== quote.destination ||
		method?.destination !== quote.destination ||
		methods.length !== 1 ||
		method.paymentMethod !== 'BEAM' ||
		method.cryptoCode !== 'BEAM' ||
		typeof invoice.createdTime !== 'string'
	)
		return 'review';
	const expected = amount(order.amount);
	if (
		!expected ||
		amount(invoice.amountDue) !== 0n ||
		[quote.amount, invoice.amountPaid, method.amount, method.amountPaid, method.totalPaid].some(
			(v) => amount(v) !== expected,
		)
	)
		return 'review';
	const receipts = list(method.payments);
	const payments = list(invoice.payments);
	const entry = receipts[0];
	if (
		receipts.length !== 1 ||
		payments.length !== 1 ||
		!entry ||
		typeof entry.txId !== 'string' ||
		!/^(?!0+$)[a-f0-9]{32}$/.test(entry.txId) ||
		entry.txId !== payments[0]?.txId ||
		amount(entry.value) !== expected ||
		amount(payments[0]?.value) !== expected ||
		typeof entry.receivedTime !== 'string' ||
		payments[0]?.receivedTime !== entry.receivedTime
	)
		return 'review';
	const created = beamTime(invoice.createdTime);
	const received = beamTime(entry.receivedTime);
	if (!(created > 0 && created <= received && received < quote.expiresAt)) return 'review';
	if (!readWallet) {
		const checkout = record(invoice.checkout);
		if (
			typeof checkout.speedPolicy !== 'string' ||
			!['HighSpeed', 'MediumSpeed', 'LowMediumSpeed', 'LowSpeed'].includes(checkout.speedPolicy) ||
			checkout.paymentTolerance !== 0 ||
			typeof entry.status !== 'string' ||
			!['Pending', 'InProgress', 'Registering', 'Completed'].includes(entry.status) ||
			payments[0]?.status !== entry.status ||
			!Number.isSafeInteger(entry.confirmations) ||
			typeof entry.confirmations !== 'number' ||
			entry.confirmations < 0 ||
			payments[0]?.confirmations !== entry.confirmations
		)
			return 'review';
		return order.beamTransaction && order.beamTransaction !== entry.txId ? 'review' : 'settled';
	}
	const rows = list(await readWallet(), 200).filter(
		(row) => row.txId === entry.txId || row.receiver === quote.destination,
	);
	const tx = rows[0];
	if (
		rows.length !== 1 ||
		tx?.txId !== entry.txId ||
		tx.receiver !== quote.destination ||
		tx.status !== 3 ||
		tx.statusString !== 'received' ||
		tx.assetId !== 0 ||
		amount(tx.amount) !== expected ||
		typeof tx.kernel !== 'string' ||
		!/^(?!0+$)[a-f0-9]{64}$/.test(tx.kernel) ||
		typeof tx.height !== 'number' ||
		!Number.isSafeInteger(tx.height) ||
		tx.height <= 0 ||
		typeof tx.createTime !== 'number' ||
		!Number.isSafeInteger(tx.createTime) ||
		tx.createTime < Math.floor(created / 1000) ||
		tx.createTime * 1000 > received ||
		typeof tx.confirmations !== 'number' ||
		!Number.isSafeInteger(tx.confirmations) ||
		tx.confirmations < 0
	)
		return 'review';
	return tx.confirmations >= 10 ? 'settled' : order.observed === 'settled' ? 'review' : 'checking';
}
