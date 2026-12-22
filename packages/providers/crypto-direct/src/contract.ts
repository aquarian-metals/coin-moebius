import { majorToMinorUnits, minorToMajorUnits } from '@aquarian-metals/coin-moebius-core';

export interface CryptoDirectPayment {
	paymentId: string;
	productId: string;
	amount: number;
	currency: string;
	asset: 'BTC';
	network: 'regtest' | 'mainnet';
	atomicAmount: string;
}

export function ensure(ok: unknown): asserts ok {
	if (!ok) throw new Error('Invalid Crypto Direct payment');
}

export function identifier(value: unknown) {
	ensure(typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/.test(value));
	return value;
}

export function payment(value: unknown, fields: string[]) {
	ensure(value && typeof value === 'object' && !Array.isArray(value));
	const data = value as Record<string, unknown>;
	const keys = [
		'paymentId',
		'productId',
		'amount',
		'currency',
		'asset',
		'network',
		'atomicAmount',
		...fields,
	];
	ensure(Object.keys(data).length === keys.length && keys.every((key) => Object.hasOwn(data, key)));
	const { currency, amount, asset, network, atomicAmount } = data;
	ensure(typeof currency === 'string' && /^[A-Z]{3}$/.test(currency));
	ensure(typeof amount === 'number' && amount > 0);
	const minor = majorToMinorUnits(amount, currency);
	ensure(Number.isSafeInteger(minor) && minorToMajorUnits(minor, currency) === amount);
	ensure(asset === 'BTC' && (network === 'regtest' || network === 'mainnet'));
	ensure(
		typeof atomicAmount === 'string' &&
			/^[1-9][0-9]{0,15}$/.test(atomicAmount) &&
			BigInt(atomicAmount) <= 2100000000000000n,
	);
	const terms: CryptoDirectPayment = {
		paymentId: identifier(data.paymentId),
		productId: identifier(data.productId),
		amount,
		currency,
		asset,
		network,
		atomicAmount,
	};
	return { data, terms };
}
