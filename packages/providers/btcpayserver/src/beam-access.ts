import { ensure, record } from './contract.js';
import { list, transport, type BTCPayConnection } from './transport.js';

export async function verifyBeamAccess(config: BTCPayConnection) {
	const { request } = transport(config);
	ensure(/^bps_[a-f0-9]{64}$/.test(config.apiKey), 'INVALID_BEAM_KEY');
	const store = '/api/v1/stores/' + config.storeId;
	const network = config.mode === 'live' ? 'mainnet' : 'regtest';
	const [server, current] = await Promise.all([
		request('/api/v1/server/info'),
		request('/api/v1/api-keys/current'),
		request(store, undefined, 'GET', true),
	]);
	const info = record(server);
	ensure(
		info.network === network &&
			info.walletConnected === true &&
			Array.isArray(info.supportedPaymentMethods) &&
			info.supportedPaymentMethods.includes('BEAM'),
		'BEAM_UNAVAILABLE',
	);
	const key = record(current);
	const permissions = key.permissions;
	ensure(
		key.apiKey === config.apiKey.slice(0, 8) + '...' &&
			Array.isArray(permissions) &&
			permissions.length === 2 &&
			['cancreateinvoice', 'canviewinvoices'].every((action) =>
				permissions.includes('btcpay.store.' + action + ':' + config.storeId),
			),
		'INVALID_BEAM_PERMISSIONS',
	);
	list(await request(store + '/invoices?orderId=connection-check&take=1'), 1);
	return network;
}
