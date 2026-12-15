# @aquarian-metals/coin-moebius-btcpayserver

Sell a book for $24 and let the buyer choose how to pay. Your site can offer cards through another provider alongside
`btcpayserver`. When the buyer chooses BTCPay, your server opens one invoice in the seller’s store. Your checkout shows
the available methods and the exact amount to send. The seller’s BTCPay server handles the payment.

## Start with a test store

From the SDK root, build and pack both packages.

```sh
npm run build
output=$(mktemp -d)
npm pack --workspace @aquarian-metals/coin-moebius-core --workspace @aquarian-metals/coin-moebius-btcpayserver --pack-destination "$output"
```

In your app directory, run `npm install "$output"/*.tgz` in the same shell.

Use a separate store on an isolated test network. Set up a [Greenfield API key](https://docs.btcpayserver.org/API/Greenfield/v1/)
for that store with `btcpay.store.cancreateinvoice` and `btcpay.store.canviewinvoices`. Register a webhook for invoice
events. Keep both secrets on your server. The SDK needs no wallet keys. Setting `mode` to `test` does not change the
network a server uses.

## Connect your server

This example uses a local Bitcoin test server. For a remote server, use a trusted HTTPS origin without a path. If sellers
supply hostnames, restrict outgoing requests to approved public addresses when the connection opens. Checking the URL
alone cannot verify where a hostname resolves.

```ts
import {
  createBTCPayServer,
  createBTCPayServerVerifier,
  type BTCPayOrders,
  type BTCPayRoute,
} from '@aquarian-metals/coin-moebius-btcpayserver/server';

export function connectBookStore(
  storeId: string,
  apiKey: string,
  orders: BTCPayOrders,
  checkQuote: BTCPayRoute['checkQuote'],
) {
  return createBTCPayServer({
    serverUrl: 'http://127.0.0.1:14142',
    storeId,
    apiKey,
    mode: 'test',
    connectionId: 'books',
    generation: 'v1',
    orders,
    routes: [{ methodId: 'BTC-CHAIN', currency: 'BTC', scale: 8, network: 'regtest', checkQuote }],
  });
}
```

Add one route per method you can verify. `scale` is the number of decimal places the asset supports.
`checkQuote({ terms, invoiceId, amount, destination, expiresAt, method })` receives the original order terms, the
amount due in the payment currency, the expiry in milliseconds and the raw invoice method. Keep the raw method private.
Check the destination, network, rate, fees and expected asset or contract against your own trusted data. For Lightning,
decode the request and check its amount, network and expiry. Use decimal strings or exact integer units throughout.
The same check runs again on payment. Compare the original quoted amount with the payment terms. A settled method
has zero remaining due, and its confirmation may arrive after the quote expired. The SDK checks when funds arrived.
BTCPay applies the store’s confirmation policy. Return `true` to accept, `{ memo: string }` to include a required memo, `{ reference: string }` for the Solana Pay reference, or `false` to refuse. The check can be asynchronous.

## Verify the token as well as the price

A USD price does not identify the token the buyer sends. For each store, match the plugin version, payment method,
network and asset against trusted configuration. Compare the invoice link, recipient, amount and transfer records again
before delivery. Reject a different contract or mint even if the ticker is identical.

- [Tether USDt 0.7.11](https://github.com/btcpayserver-tether/BTCPayServer.Plugins.USDt/tree/0.7.11)
  and [USDC 0.0.7](https://github.com/rockstardev/BTCPayServer.Plugins.USDC/tree/v0.0.7) have separate Ethereum
  and Sepolia methods. The SDK builds an Ethereum token transfer link with six decimal places, the chain ID and the
  exact contract. Match the case of the invoice currency (`USDt` or `USDC`). Check the recipient checksum on your
  server. The Sepolia USDt contract is a test token. These methods do not pay in native ETH.
- [Hyle’s Zano plugin](https://github.com/hyle-team/btcpayserver-zano-plugin/tree/80080827f25d088b2b0ccf354119f9b8607c9181)
  registers one method per asset. The SDK recognizes `ZANO-CHAIN` with 12 decimals and `ZANOFUSD-CHAIN` with
  currency `ZANOFUSD`, four decimals and the exact Freedom Dollar asset for the selected network.
  The [testnet ID](https://testnet.explorer.zano.org/assets) differs from the mainnet ID. Verify the store network separately.
  `decodeZanoDestination` decodes classic integrated addresses. Validate the last four bytes against the first four
  bytes of Keccak-256 of the preceding 74 bytes. Match the eight-byte payment ID and the plugin’s asset ID. Require
  confirmations and check the rate policy. A test token can have the same name as fUSD.
- For native ETH, `ETH-SEPOLIA` and `ETH-ETHEREUM` use a wallet link with a value in wei.
  [Pax Gold](https://docs.paxos.com/guides/path/supported-networks) uses `PAXG-SEPOLIA` or `PAXG-ETHEREUM`
  with 18 decimal places. [Tether Gold](https://tether.to/en/supported-protocols/) uses `XAUT-ETHEREUM`
  with six. The SDK checks the network and token contract before it builds the wallet link. It refuses
  `XAUT-SEPOLIA` because we have no verified test contract. A QR code alone does not verify settlement.
- Keep SOL and Solana tokens unavailable until you have verified your store’s plugin and payment records.
  For Solana tokens, confirm the exact mint. Do not reuse Ethereum token instructions on Solana.

BTCPay Server 2.5.0 settled public Sepolia transfers of 20 USDC and 24 USDt using the plugins above.
A custom Sepolia plugin also supplied ETH and PAXG invoices. These checks used test funds and isolated
delivery tests. Normal Test mode suppresses email and downloads.
Coin Moebius does not install plugins on your server.

## Handle checkout requests

Serve a JSON POST endpoint at `/api/checkout/btcpayserver`. Validate `version: 1`, the buyer’s session and each action.
Return the SDK result as JSON with `Cache-Control: no-store`.

| Action   | What your endpoint does                                                                                                                                                                                                               |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `create` | Check `productId` and any optional `routeId` against your catalog. Bind the buyer’s `retryKey` to one purchase and one approved connection before calling `server.create({ orderId, orderToken, amount: '24.00', currency: 'USD' })`. |
| `select` | Look up the purchase and its original connection from the private token. Call `server.selectMethod(orderId, orderToken, methodId)`. The SDK activates the method if needed and reads the invoice again.                               |
| `status` | Resolve the same purchase and call `server.status(orderId, orderToken)`.                                                                                                                                                              |

Generate a unique opaque order ID and a separate unpredictable order token on your server. Keep tokens out of URLs and
logs. Reuse the same terms and identifiers on retries. Keep the original connection and key generation available for open
orders, even after key rotation. Two servers can issue the same invoice ID.

Implement `orders.load(orderId)` to return the saved order or `null`. Write the whole order atomically in
`orders.save(order, expectedRevision)`. A null revision allows only a new row. Otherwise update only if the stored revision
matches. Return `true` only when the write succeeds. After an uncertain create, `server.recover(orderId)` looks for one
matching invoice. If you see `CREATE_UNRESOLVED`, keep the order on hold while you reconcile it.
An explicit 4xx refusal returns `CREATE_REFUSED` and blocks further attempts on that order. Check the
store and the order before allowing a new purchase. For Greenfield the invoice requests only the configured
payment methods. The SDK also filters the response. A price that would change when passed to the payment
manager fails with `PRICE_PRECISION_LOSS` before the order is saved. Keep using the exact decimal strings
for accounting.

## Show the buyer’s choices

Use one provider instance per purchase. Supply the saved retry key and a renderer for your existing checkout.

```ts
import { createBTCPayServerProvider, type BTCPayCheckout } from '@aquarian-metals/coin-moebius-btcpayserver';

export async function buyBook(retryKey: string, render: (view: BTCPayCheckout) => void) {
  const provider = createBTCPayServerProvider({
    checkoutEndpoint: '/api/checkout/btcpayserver',
    retryKey,
    onState: render,
  });
  const { orderToken } = await provider.create('book');
  return {
    choose: (methodId: string) => provider.selectMethod(orderToken, methodId),
    refresh: () => provider.status(orderToken),
  };
}
```

For `choose`, list `methods` and pass the selected ID to `choose`. For `instructions`, show the exact amount, currency,
network, destination, any memo and expiry. Offer a wallet link only when `instructions.uri` exists. Call `refresh` to
check progress. Hide payment instructions while `checking`, on `review`, or once the order is `expired` or `settled`.
The payment manager’s `initiate` also supports pending and error callbacks. Use `onState` for the checkout steps.

## Verify updates before delivery

Select the verifier from your saved connection and mode. Limit incoming requests to 1 MiB and preserve the original bytes.

```ts
export async function verifyUpdate(
  request: Request,
  server: ReturnType<typeof connectBookStore>,
  webhookId: string,
  webhookSecret: string,
) {
  const verifier = createBTCPayServerVerifier({ server, webhookId, webhookSecret });
  return verifier.verify(new Uint8Array(await request.arrayBuffer()), request.headers);
}
```

The verifier checks `BTCPay-Sig` against the raw body, then reads the bound invoice again. You trust the connected server
to report payment. Ignore `null` events and hold delivery on errors. Only `success` can authorize delivery. It requires a
settled invoice with payments matching the saved quote. Unpaid expiry maps to `failed`. Other states return `pending`.
An on-time partial payment stays in `checking` while the original quote holds. If a fee changes the total after the
first transfer, the order moves to `review`. Read exact prices from `metadata.exactAmount` and the quoted payment
amount from `metadata.payAmount` when present.

A verified refund, manual settlement or overpayment notice puts the order on hold in your order store. Later
notifications and status checks leave the hold in place. Your server can also call `server.holdForReview(orderId, invoiceId)`.
Keep held orders out of automated delivery. Have the seller reconcile the invoice and transfers before recording a
manual decision separately. If an update fails, keep it queued for retry and do not acknowledge it as handled.

Track `metadata.originalDeliveryId` per connection and generation to recognize retries. In one database transaction,
check the saved order is still settled, record the sale and queue delivery once per order. A browser callback or a
second signed event must never release a second copy. Recheck missed updates on the server with
`server.recheck(orderId, invoiceId)`.

## Check each method

`server.inventory(orderId, orderToken)` lists methods on that invoice, including unconfigured ones. An entry marked
`configured` means the route matches. Test a real wallet and settlement separately for each server and plugin version.

- Custom methods need a matching route and complete wallet instructions. Keep the network and `assetId` with each token.
  A plugin that requires its own checkout, or a method ending in `-LNURL`, needs a separate flow.
- The [Pirate Chain](https://github.com/PirateNetwork/btcpayserver/tree/fb9b40b431bd0c189a1a2e0ad185345591a6169f) profile
  (`pirate`) accepts ARRR at eight decimal places. Verify the shielded address and an independent ARRR rate.
- The [Beam](https://github.com/vsnation/btcpay-beam/blob/757ff4774d4b774d71cc511b3c11d2cc3c440a76/app/routes/invoices.py)
  profile (`beam`) requires `isolatedBeamStore: true`. Use a dedicated receiving wallet. Pass the exact BEAM price
  in whole groth (100,000,000 per BEAM). Use mainnet for live payments. With [invoice permissions](https://github.com/vsnation/btcpay-beam/pull/2)
  enforced, set `verifyBeamInvoices: true` and grant only `btcpay.store.cancreateinvoice:STORE_ID` and
  `btcpay.store.canviewinvoices:STORE_ID`. Replace STORE*ID with your store ID. Configure a signed webhook for
  invoice settlement. Checkout waits for the automatic settlement notification and verifies the payment on the
  invoice and its payment method. BeamPay applies the store's speed policy. Never use an unrestricted key.
  For older servers, use `verifyBeamReceipts: true` and an invoice proxy
  with a separate `cmbeam1*` credential followed by 64 lowercase hex digits. Keep the BeamPay key on the seller's server.
  The proxy must restrict access to invoices and receipt reads. The prefix alone grants no protection. Without receipt
  checks, test settlements stay under review.
- The [Grin plugin](https://github.com/Such-Software/btcpayserver-grin-plugin/tree/2160c0ff19ed2679cee1e4eac727502085cccc41)
  uses `createGrinExchange` separately with version 1.3.5. Supply a trusted transport and a wallet validator for
  the signed reply. Guard repeated submissions in durable storage and match confirmations to the original Greenfield
  payment before delivery.
