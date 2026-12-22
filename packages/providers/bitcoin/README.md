# @aquarian-metals/coin-moebius-bitcoin

Self-hosted Bitcoin provider for **[Coin Moebius](https://github.com/aquarian-metals/coin-moebius)**. No custodial third-party gateway, no API keys to a payment processor, no merchant-tax-form-collecting middleman. The merchant runs `bitcoind`, this package supplies everything else.

The package has three entries.

- `@aquarian-metals/coin-moebius-bitcoin` — **browser** entry. Modal-rendering provider that posts to your own checkout endpoint and shows the buyer a fresh Bitcoin address, the exact amount, and a `bitcoin:` link.
- `@aquarian-metals/coin-moebius-bitcoin/server` — **server** entry. `createBitcoinCreator` (mints a labeled address per checkout), `createBitcoinVerifier` (validates indexer webhooks), `createBitcoinIndexer` (the long-running chain watcher). **Never import this from browser code.**
- `@aquarian-metals/coin-moebius-bitcoin/direct` is a separate server entry for Crypto Direct tests on a private Bitcoin Core regtest network. It reads a saved order without asking a seller to run a node.

## Crypto Direct on Bitcoin regtest

Use the local Core and Bitcoin packages from the same build. This entry is unreleased. Never import it in browser code. The standalone setup tool handles account creation. Neither the SDK nor checkout needs a recovery phrase or spending key.

### Reserve an address

After the buyer picks Bitcoin, load the receiving record that the seller approved for this store in Test mode. Both manual entry and setup must supply exactly `{ version: 1, network: 'regtest', asset: 'BTC', format: 'p2wpkh', receive }`. The `receive` field holds the public receiving branch for `m/84'/1'/0'/0`. The SDK checks a canonical public `tpub` at depth 4 and child 0. Those fields alone cannot prove the earlier path, ownership or consent. Keep the branch private because it reveals other receiving addresses.

```ts
import { deriveBitcoinDirectAddress, readBitcoinDirectPayment } from '@aquarian-metals/coin-moebius-bitcoin/direct';
import type { CryptoDirectPaymentRequest } from '@aquarian-metals/coin-moebius-core';

const receiveIndex = 20;
const payment: CryptoDirectPaymentRequest = {
  version: 1,
  mode: 'test',
  storeId: 'proj_A0123456789bcdef',
  orderId: 'ord_A0123456789bcdef',
  paymentId: 'cd_btc_A0123456789bcdef',
  walletVersion: 3,
  network: 'regtest',
  asset: 'BTC',
  format: 'p2wpkh',
  receiveIndex,
  address: deriveBitcoinDirectAddress(receiving, receiveIndex),
  atomicAmount: '50000',
  expiresAt: nowMs() + 900_000,
};
```

The example assumes a reserved index and a trusted server clock. Use the prefixes shown with 16 random URL-safe characters each. Store the amount as a positive whole number of satoshis in decimal text without leading zeros. The maximum is 2,100,000,000,000,000 satoshis. Use a positive integer wallet version, a zero-based index below 2³¹ and a 13-digit Unix time in milliseconds.

Your server must reserve the index and save the full request together before showing a destination. Prevent reuse across stores sharing a branch. Keep the saved order and its original wallet version across retries, key changes and expiry. Never assign a shown address to another order.

### Read an order

Start with an authorized server lookup. Ignore shopper-supplied order details, payment links and addresses.

```ts
const { storeId, orderId, paymentId, mode } = payment;
const result = await readBitcoinDirectPayment(
  { storeId, orderId, paymentId, mode },
  { nowMs, loadPayment, loadWallet },
);
```

- `loadPayment` looks up the saved request by all four authorized fields. `loadWallet` looks up the exact historical version and returns only `{ storeId, mode, walletVersion, receiving }`. Both return promises. The SDK derives the address again and compares it with the saved address.
- `nowMs` reads a trusted server clock in milliseconds. Keep time monotonic across requests and store expiry decisions. The SDK checks time before and after both reads. It keeps no state between calls.
- Only send `result.checkout` to the buyer while the order is pending. In this example its link is `bitcoin:<address>?amount=0.0005`. Use `atomicAmount` for exact values. The existing Bitcoin renderer also expects the numeric display field `btcAmount`.
- At or after expiry, `result.status` is `expired` and `result.checkout` is null. Keep `result.payment` on the server for matching late deposits. An issued link can still be paid. Neither result proves receipt or authorizes delivery.

An invalid branch or index throws `INVALID_BITCOIN_DIRECT_RECEIVING` during derivation. A failed read, wrong binding, invalid clock or malformed record throws `INVALID_BITCOIN_DIRECT_PAYMENT`. Stop checkout and investigate without logging the input. Only native BTC on regtest in Test mode is accepted. Live mode, tokens, other chains, extra fields and unknown versions are refused.

## Why a self-hosted Bitcoin provider

Custodial gateways (Cryptomus, NOWPayments, BTCPay-as-a-service) ask you to trust them with your money, your KYC, and your geo-availability. Self-hosting Bitcoin gives you:

- **No counterparty.** Funds land directly in a wallet you control. No "gateway froze our account" thread on r/Bitcoin ends with your store.
- **No third-party API keys.** Nothing on a vendor's dashboard can be revoked from under you.
- **No geo limits.** Cryptomus is geo-blocked in the US; NOWPayments is fine but is a custodian. Self-hosted has no political surface.
- **No fee skim.** The only fee is the Bitcoin network fee, which the buyer pays.

The trade-off is operational: you (or your VPS) run a Bitcoin node. This package makes the wiring on top of that as small as possible.

## Install

```bash
npm install @aquarian-metals/coin-moebius-bitcoin
```

The server entry uses Web Crypto (`crypto.subtle`) for HMAC and `fetch` for the node's JSON-RPC — works in up-to-date Node 22, 24 or 26, Cloudflare Workers, Deno, and Bun. Only the separate `/direct` entry imports the Scure libraries.

## Use — browser

```ts
import { createBitcoinProvider } from '@aquarian-metals/coin-moebius-bitcoin';
import { createPaymentManager } from '@aquarian-metals/coin-moebius';

const payments = createPaymentManager({
  providers: [
    createBitcoinProvider({
      checkoutEndpoint: '/api/checkout/bitcoin',
      statusEndpoint: '/api/payment-status',
    }),
  ],
});

document.getElementById('buy-with-bitcoin')?.addEventListener('click', () => {
  payments.initiate({ productId: 'ebook-42', amount: 19.99, currency: 'USD' });
});
```

## Use — server (overview)

Three serverless functions / handlers, plus one long-running indexer:

1. `POST /api/checkout/bitcoin` — the browser posts here; you call `createBitcoinCreator(...)` and return its result.
2. `POST /api/payment-webhook` — the **indexer** posts here; you call `verifierRegistry.verify(...)` and fulfill orders on `'success'`.
3. `GET /api/payment-status?paymentId=…` — the browser polls here; you return the current `PaymentRecord` from your store.
4. **The indexer process** — see "Running the indexer" below.

```js
// /api/checkout/bitcoin
import { createBitcoinCreator } from '@aquarian-metals/coin-moebius-bitcoin/server';
import { myProductionStore } from './store.js';

const create = createBitcoinCreator({
  rpcUrl: process.env.BITCOIN_RPC_URL,
  wallet: 'shop',
  rpcUser: process.env.BITCOIN_RPC_USER,
  rpcPassword: process.env.BITCOIN_RPC_PASSWORD,
  store: myProductionStore,
  btcPerUnit: async (currency) => {
    // You decide where prices come from — CoinGecko, Kraken ticker,
    // pinned constant. Coin Moebius does not call any oracle.
    return 1 / (await fetchBitcoinPriceFromMyOracle(currency));
  },
});

export default async (req) => {
  const { productId } = await req.json();
  // Price from your own catalog, never from the request: the browser is the
  // buyer's, and a buyer can send any amount they like.
  const price = await priceOf(productId);
  if (!price) return new Response('Unknown product', { status: 404 });
  return Response.json(await create({ productId, ...price }));
};
```

```js
// /api/payment-webhook
import { createVerifierRegistry } from '@aquarian-metals/coin-moebius-server';
import { createBitcoinVerifier } from '@aquarian-metals/coin-moebius-bitcoin/server';

const verifiers = createVerifierRegistry();
verifiers.register('bitcoin', createBitcoinVerifier({ hmacSecret: process.env.BITCOIN_HMAC_SECRET }).verify);

export default async (req) => {
  const result = await verifiers.verify(await req.text(), Object.fromEntries(req.headers));
  if (result?.status === 'success') {
    // Fulfill the order. This handler MUST be idempotent — like every
    // webhook receiver, you may get a duplicate.
  }
  return new Response('', { status: 200 });
};
```

## Running the indexer

The indexer is the long-running process that watches the node's wallet and converts on-chain events into webhook posts. **It must run inside the same private network as `bitcoind`.** It never accepts inbound network traffic; it only makes outbound calls to the node's RPC (private network) and to your webhook endpoint (HTTPS).

```js
// indexer.js
import { createBitcoinIndexer } from '@aquarian-metals/coin-moebius-bitcoin/server';
import { myProductionStore } from './store.js';

const indexer = createBitcoinIndexer({
  rpcUrl: process.env.BITCOIN_RPC_URL,
  wallet: 'shop',
  rpcUser: process.env.BITCOIN_RPC_USER,
  rpcPassword: process.env.BITCOIN_RPC_PASSWORD,
  store: myProductionStore,
  webhookUrl: process.env.BITCOIN_WEBHOOK_URL,
  hmacSecret: process.env.BITCOIN_HMAC_SECRET,
  requiredConfirmations: 1,
  pollIntervalMs: 30_000,
});

const stop = indexer.start();
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
```

## Why downtime is cheap

The indexer is **catch-up by design**. If it's offline for an hour, the next tick queries the node for the missed block range and emits the webhooks then. Buyers see a stale "pending" during the outage; nothing is lost, nothing requires manual reconciliation.

Compared to a hosted gateway, where downtime on the gateway's end means missed events and refund tickets, your operational SLA for self-hosted Bitcoin is "eventually consistent within a few minutes." That's a much easier bar to meet than "five-nines uptime," and it's the property that makes self-hosting realistic for indie merchants who don't run an ops team.

## Node setup notes

The minimum the merchant needs running, in production:

```bash
# bitcoin.conf
server=1
prune=550
rpcbind=127.0.0.1
rpcallowip=127.0.0.1
rpcuser=shop
rpcpassword=<long random password>
```

```bash
# A watch-only wallet holding only your public descriptor.
bitcoin-cli -named createwallet wallet_name=shop disable_private_keys=true blank=true load_on_startup=true
bitcoin-cli -rpcwallet=shop importdescriptors '[{"desc":"wpkh([…]xpub…/0/*)#…","active":true,"range":[0,999],"timestamp":"now"}]'
```

**Never expose the node's RPC to the public internet.** See [`docs/self-hosted-bitcoin.md`](https://github.com/aquarian-metals/coin-moebius/blob/main/docs/self-hosted-bitcoin.md) for the full walkthrough, including where the descriptor comes from, a regtest recipe for trying it without real money, and troubleshooting.

## Related

- For self-hosted Monero or Zano, see `@aquarian-metals/coin-moebius-monero` and `@aquarian-metals/coin-moebius-zano`.
- For custodial crypto on a hosted gateway, see `@aquarian-metals/coin-moebius-nowpayments`.
- For fiat (Stripe), see `@aquarian-metals/coin-moebius-stripe`.
- For Goldbacks, cash, check, or barter, see `@aquarian-metals/coin-moebius-manual`.

See the [main README](https://github.com/aquarian-metals/coin-moebius#readme) for the full quick-start, and `examples/static-site-demo/bitcoin/` for a copy-paste deployment.

## License

MIT — see [LICENSE](./LICENSE).
