export interface BTCPayMethod {
	methodId: string;
	currency: string;
	network: string;
	assetId?: string;
}

export interface BTCPayInstructions extends BTCPayMethod {
	amount: string;
	destination: string;
	expiresAt: number;
	uri?: string;
	memo?: string;
	reference?: string;
}

export type BTCPayCheckout = {
	version: 1;
	orderId: string;
	orderToken: string;
	amount: string;
	currency: string;
} & (
	| { state: 'choose'; methods: BTCPayMethod[] }
	| { state: 'instructions'; instructions: BTCPayInstructions }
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

export function units(value: unknown, scale = 30): bigint {
	ensure(Number.isInteger(scale) && scale >= 0 && scale <= 30, 'INVALID_SCALE');
	const [whole, fraction = ''] = decimal(value, true).split('.');
	ensure(!/[1-9]/.test(fraction.slice(scale)), 'PRECISION_LOSS');
	return BigInt(whole + fraction.slice(0, scale).padEnd(scale, '0'));
}

export function eventAmount(value: string): number {
	const amount = Number(decimal(value));
	ensure(amount <= Number.MAX_SAFE_INTEGER, 'PRICE_PRECISION_LOSS');
	const [digits, exponent = '0'] = String(amount).split('e');
	ensure(units(digits) === units(value) * 10n ** -BigInt(exponent), 'PRICE_PRECISION_LOSS');
	return amount;
}

const testFreedomDollarId = '625829188fa787fb71153aa09d251c162be072eaf5402888032d014d7ad4bf9e';
const freedomDollarId = '86143388bd056a8f0bab669f78f14873fac8e2dd8d57898cdb725a2d5e2e4f8f';
const base58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';

export function decodeZanoDestination(address: string): Uint8Array {
	ensure(typeof address === 'string' && address.length === 108, 'INVALID_DESTINATION');
	const bytes = new Uint8Array(78);
	for (let start = 0, offset = 0; start < address.length; start += 11, offset += 8) {
		let block = 0n;
		for (const character of address.slice(start, start + 11)) {
			const digit = base58.indexOf(character);
			ensure(digit >= 0, 'INVALID_DESTINATION');
			block = block * 58n + BigInt(digit);
		}
		for (let i = Math.min(offset + 8, bytes.length) - 1; i >= offset; --i) {
			bytes[i] = Number(block & 255n);
			block >>= 8n;
		}
		ensure(block === 0n, 'INVALID_DESTINATION');
	}
	ensure(bytes[0] === 0xf8 && bytes[1] === 0x6c, 'INVALID_DESTINATION');
	return bytes;
}

function zanoScale({ methodId, currency, network, assetId }: BTCPayMethod) {
	if (methodId === 'ZANO-CHAIN') {
		ensure(currency === 'ZANO' && assetId === undefined, 'INVALID_ASSET');
		ensure(network === 'mainnet' || network === 'testnet', 'INVALID_NETWORK');
		return 12;
	}
	if (methodId === 'ZANOFUSD-CHAIN') {
		ensure(network === 'mainnet' || network === 'testnet', 'INVALID_NETWORK');
		const expected = network === 'mainnet' ? freedomDollarId : testFreedomDollarId;
		ensure(currency === 'ZANOFUSD' && assetId === expected, 'INVALID_ASSET');
		return 4;
	}
	ensure(
		!/^ZANO(?:FUSD)?-CHAIN$/i.test(methodId) &&
			currency.toUpperCase() !== 'ZANOFUSD' &&
			assetId?.toLowerCase() !== freedomDollarId &&
			assetId?.toLowerCase() !== testFreedomDollarId,
		'INVALID_ASSET',
	);
	return undefined;
}

const ethereumAssets = new Map<string, { currency: string; scale: number; assetId?: string }>([
	['ETH-ETHEREUM', { currency: 'ETH', scale: 18 }],
	['ETH-SEPOLIA', { currency: 'ETH', scale: 18 }],
	[
		'PAXG-ETHEREUM',
		{ currency: 'PAXG', scale: 18, assetId: '0x45804880de22913dafe09f4980848ece6ecbaf78' },
	],
	[
		'PAXG-SEPOLIA',
		{ currency: 'PAXG', scale: 18, assetId: '0xe0d215bc63580325794d858c9c49f61e77704501' },
	],
	[
		'XAUT-ETHEREUM',
		{ currency: 'XAUT', scale: 6, assetId: '0x68749665ff8d2d112fa859aa293f07a622782f38' },
	],
	[
		'USDC-ETHEREUM',
		{ currency: 'USDC', scale: 6, assetId: '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48' },
	],
	[
		'USDT-ETHEREUM',
		{ currency: 'USDt', scale: 6, assetId: '0xdac17f958d2ee523a2206206994597c13d831ec7' },
	],
	[
		'USDC-SEPOLIA',
		{ currency: 'USDC', scale: 6, assetId: '0x1c7d4b196cb0c7b01d743fbc6116a902379c7238' },
	],
	[
		'USDT-SEPOLIA',
		{ currency: 'USDt', scale: 6, assetId: '0xf02d1af3c9ec13f4e9e986f2de75da96d75a57b0' },
	],
]);

function ethereumAsset(method: BTCPayMethod) {
	const asset = ethereumAssets.get(method.methodId);
	if (!asset) {
		ensure(
			!ethereumAssets.has(method.methodId.toUpperCase()) &&
				!/^(ETH|PAXG|XAUT)(-|$)/i.test(method.methodId) &&
				!/^(ETH|PAXG|XAUT)$/i.test(method.currency),
			'INVALID_ASSET',
		);
		return;
	}
	ensure(method.currency === asset.currency && method.assetId === asset.assetId, 'INVALID_ASSET');
	const sepolia = method.methodId.endsWith('-SEPOLIA');
	ensure(method.network === (sepolia ? 'testnet' : 'mainnet'), 'INVALID_NETWORK');
	return { ...asset, chain: sepolia ? 11155111 : 1 };
}

const solanaMints = new Map([
	['USDC-SOLANA/mainnet', 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'],
	['USDC-SOLANA/devnet', '4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU'],
	['USDT-SOLANA/mainnet', 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB'],
]);

function solanaKey(value: unknown): asserts value is string {
	ensure(
		typeof value === 'string' && value.length >= 32 && value.length <= 44,
		'INVALID_SOLANA_KEY',
	);
	let n = 0n;
	for (const ch of value) {
		const i = base58.indexOf(ch);
		ensure(i >= 0, 'INVALID_SOLANA_KEY');
		n = n * 58n + BigInt(i);
	}
	const zeros = /^1*/.exec(value)?.[0].length ?? 0;
	ensure(n !== 0n && Math.ceil(n.toString(2).length / 8) + zeros === 32, 'INVALID_SOLANA_KEY');
}

function solanaScale(method: BTCPayMethod) {
	const { methodId, currency, network, assetId } = method;
	if (!/^(SOL|USDC|USDT)-SOLANA$/i.test(methodId)) return undefined;
	ensure(methodId === currency + '-SOLANA' && currency === currency.toUpperCase(), 'INVALID_ASSET');
	ensure(network === 'mainnet' || network === 'devnet', 'INVALID_NETWORK');
	if (currency === 'SOL') {
		ensure(assetId === undefined, 'INVALID_ASSET');
		return 9;
	}
	ensure(
		assetId !== undefined && solanaMints.get(methodId + '/' + network) === assetId,
		'INVALID_ASSET',
	);
	return 6;
}

export function methodScale(method: BTCPayMethod) {
	return solanaScale(method) ?? zanoScale(method) ?? ethereumAsset(method)?.scale;
}

export function methodInfo(value: unknown): BTCPayMethod {
	const { methodId, currency, network, assetId } = record(value);
	ensure(typeof network === 'string' && /^[\w][\w. -]{0,63}$/.test(network), 'INVALID_NETWORK');
	const method: BTCPayMethod = {
		methodId: identifier(methodId),
		currency: currencyCode(currency),
		network,
	};
	if (assetId !== undefined) {
		ensure(typeof assetId === 'string' && /^[\w.:-]{1,192}$/.test(assetId), 'INVALID_ASSET');
		method.assetId = assetId;
	}
	methodScale(method);
	return method;
}

const schemes = new Map([
	['BTC', 'bitcoin'],
	['LTC', 'litecoin'],
	['DOGE', 'dogecoin'],
	['DASH', 'dash'],
	['XMR', 'monero'],
	['ARRR', 'pirate'],
	['ZEC', 'zcash'],
	['DCR', 'decred'],
	['GRS', 'groestlcoin'],
	['MONA', 'monacoin'],
]);

export function walletLink(
	method: BTCPayMethod,
	address: string,
	amount: string,
	reference?: string,
): string | undefined {
	const solana = solanaScale(method);
	if (solana !== undefined) {
		solanaKey(address);
		solanaKey(reference);
		ensure(
			reference !== address && reference !== method.assetId && address !== method.assetId,
			'INVALID_REFERENCE',
		);
		ensure(units(decimal(amount), solana) <= 0xffffffffffffffffn, 'INVALID_AMOUNT');
		const mint = method.assetId ? '&spl-token=' + method.assetId : '';
		return 'solana:' + address + '?amount=' + amount + mint + '&reference=' + reference;
	}
	ensure(reference === undefined, 'INVALID_REFERENCE');
	const scale = zanoScale(method);
	if (scale !== undefined) {
		decodeZanoDestination(address);
		ensure(units(decimal(amount), scale) <= 0xffffffffffffffffn, 'INVALID_AMOUNT');
		const asset = method.assetId ? '&asset_id=' + method.assetId : '';
		return 'zano:action=send&address=' + address + '&amount=' + amount + asset;
	}
	const token = ethereumAsset(method);
	if (token) {
		ensure(
			/^0x[a-fA-F0-9]{40}$/.test(address) &&
				!/^0x0{40}$/.test(address) &&
				!Array.from(ethereumAssets.values()).some(
					(asset) => asset.assetId === address.toLowerCase(),
				),
			'INVALID_DESTINATION',
		);
		const atomic = units(decimal(amount), token.scale);
		if (!token.assetId)
			return 'ethereum:' + address.toLowerCase() + '@' + token.chain + '?value=' + atomic;
		return (
			'ethereum:' +
			token.assetId +
			'@' +
			token.chain +
			'/transfer?address=' +
			address.toLowerCase() +
			'&uint256=' +
			atomic
		);
	}
	if (method.assetId) return undefined;
	if (method.methodId === 'BTC-LN' || method.methodId === 'GRS-LN') {
		ensure(/^ln[a-z0-9]{20,4094}$/i.test(address), 'INVALID_PAYMENT_REQUEST');
		return 'lightning:' + address;
	}
	const scheme = schemes.get(method.currency);
	if (!scheme) return undefined;
	const key = method.currency === 'XMR' ? 'tx_amount' : 'amount';
	return scheme + ':' + address + '?' + key + '=' + amount;
}

export function instructionsFor(value: unknown): BTCPayInstructions {
	const item = record(value);
	const method = methodInfo(item);
	const { destination, expiresAt, uri, memo, reference } = item;
	const amount = decimal(item.amount);
	ensure(
		typeof destination === 'string' && /^[a-zA-Z0-9_-]{4,4096}$/.test(destination),
		'INVALID_DESTINATION',
	);
	ensure(
		typeof expiresAt === 'number' && Number.isSafeInteger(expiresAt) && expiresAt > Date.now(),
		'QUOTE_EXPIRED',
	);
	const result: BTCPayInstructions = { ...method, amount, destination, expiresAt };
	if (solanaScale(method) !== undefined) {
		solanaKey(reference);
		result.reference = reference;
	} else {
		ensure(reference === undefined, 'INVALID_REFERENCE');
	}
	if (memo !== undefined) {
		ensure(typeof memo === 'string' && /^[a-zA-Z0-9_.-]{1,128}$/.test(memo), 'INVALID_MEMO');
		result.memo = memo;
	}
	if (uri !== undefined || methodScale(method) !== undefined) {
		ensure(
			!memo &&
				typeof uri === 'string' &&
				uri === walletLink(method, destination, amount, result.reference),
			'INVALID_WALLET_LINK',
		);
		result.uri = uri;
	}
	return result;
}

export function parseCheckout(value: unknown): BTCPayCheckout {
	const data = record(value);
	ensure(data.version === 1, 'UNSUPPORTED_VERSION');
	const base = {
		version: 1 as const,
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
	if (state === 'instructions')
		return { ...base, state, instructions: instructionsFor(data.instructions) };
	ensure(
		state === 'checking' || state === 'settled' || state === 'expired' || state === 'review',
		'INVALID_STATE',
	);
	return { ...base, state };
}
