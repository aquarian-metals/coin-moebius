import { majorToMinorUnits, minorToMajorUnits } from '@aquarian-metals/coin-moebius-core';

export const coins = {
	BTC: { networks: ['regtest', 'mainnet'], decimals: 8 },
	XMR: { networks: ['stagenet', 'mainnet'], decimals: 12 },
	ETH: { networks: ['sepolia', 'mainnet'], decimals: 18 },
	USDC: { networks: ['sepolia', 'mainnet'], decimals: 6 },
	USDT: { networks: ['mainnet'], decimals: 6 },
	DAI: { networks: ['mainnet'], decimals: 18 },
	PAXG: { networks: ['mainnet'], decimals: 18 },
	XAUT: { networks: ['mainnet'], decimals: 6 },
	ZANO: { networks: ['testnet', 'mainnet'], decimals: 12 },
	FUSD: { networks: ['testnet', 'mainnet'], decimals: 4 },
} as const;
export type CryptoDirectAsset = keyof typeof coins;
export type CryptoDirectNetwork = (typeof coins)[CryptoDirectAsset]['networks'][number];

const ethereumChains: Partial<Record<CryptoDirectNetwork, number>> = {
	sepolia: 11155111,
	mainnet: 1,
};
const ethereumContracts: Partial<
	Record<CryptoDirectAsset, Partial<Record<CryptoDirectNetwork, string>>>
> = {
	ETH: {},
	USDC: {
		sepolia: '0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238',
		mainnet: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48',
	},
	USDT: { mainnet: '0xdAC17F958D2ee523a2206206994597C13D831ec7' },
	DAI: { mainnet: '0x6B175474E89094C44Da98b954EedeAC495271d0F' },
	PAXG: { mainnet: '0x45804880De22913dAFE09f4980848ECE6EcbAf78' },
	XAUT: { mainnet: '0x68749665FF8D2d112Fa859AA293F07A622782F38' },
};

const zanoCoin = 'd6329b5b1f7c0805b5c345f4957554002a2f557845f64d7645dae0e051a6498a';
const zanoAssets: Partial<Record<CryptoDirectAsset, Partial<Record<CryptoDirectNetwork, string>>>> =
	{
		ZANO: { testnet: zanoCoin, mainnet: zanoCoin },
		FUSD: {
			testnet: '625829188fa787fb71153aa09d251c162be072eaf5402888032d014d7ad4bf9e',
			mainnet: '86143388bd056a8f0bab669f78f14873fac8e2dd8d57898cdb725a2d5e2e4f8f',
		},
	};

export interface CryptoDirectPayment {
	paymentId: string;
	productId: string;
	amount: number;
	currency: string;
	asset: CryptoDirectAsset;
	network: CryptoDirectNetwork;
	atomicAmount: string;
}

export function ensure(ok: unknown): asserts ok {
	if (!ok) throw new Error('Invalid Crypto Direct payment');
}

export function isAsset(value: unknown): value is CryptoDirectAsset {
	return typeof value === 'string' && Object.hasOwn(coins, value);
}

export function isNetwork(value: unknown): value is CryptoDirectNetwork {
	return Object.values(coins).some((coin) => coin.networks.some((network) => network === value));
}

export function onNetwork(
	asset: CryptoDirectAsset,
	network: unknown,
): network is CryptoDirectNetwork {
	return coins[asset].networks.some((supported) => supported === network);
}

export function onEthereum(asset: CryptoDirectAsset) {
	return Object.hasOwn(ethereumContracts, asset);
}

export function ethereumTarget(asset: CryptoDirectAsset, network: CryptoDirectNetwork) {
	const chainId = ethereumChains[network];
	ensure(onEthereum(asset) && onNetwork(asset, network) && chainId);
	const contract = ethereumContracts[asset]?.[network] ?? null;
	ensure(asset === 'ETH' || contract);
	return { chainId, contract };
}

export function onZano(asset: CryptoDirectAsset) {
	return Object.hasOwn(zanoAssets, asset);
}

export function zanoAssetId(asset: CryptoDirectAsset, network: CryptoDirectNetwork) {
	const assetId = zanoAssets[asset]?.[network];
	ensure(onNetwork(asset, network) && assetId);
	return assetId;
}

function largestAmount(asset: CryptoDirectAsset) {
	if (onEthereum(asset)) return 10n ** BigInt(coins[asset].decimals + 9);
	return onZano(asset) ? 10n ** BigInt(coins[asset].decimals + 6) : 2100000000000000n;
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
	ensure(isAsset(asset) && onNetwork(asset, network));
	ensure(
		typeof atomicAmount === 'string' &&
			/^[1-9][0-9]{0,27}$/.test(atomicAmount) &&
			BigInt(atomicAmount) <= largestAmount(asset),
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
