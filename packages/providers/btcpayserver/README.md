# @aquarian-metals/coin-moebius-btcpayserver

Sell a book for $24 and let the buyer choose how to pay. Your site can offer cards through another provider alongside
`btcpayserver`. When the buyer chooses BTCPay, your server opens one invoice in the seller’s store. Your checkout lists
the coins that store accepts. When the buyer picks one, the seller’s BTCPay checkout opens on that coin and takes the
payment. Your server delivers the order once BTCPay reports the invoice settled.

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
} from '@aquarian-metals/coin-moebius-btcpayserver/server';

export function connectBookStore(storeId: string, apiKey: string, orders: BTCPayOrders) {
  return createBTCPayServer({
    serverUrl: 'http://127.0.0.1:14142',
    storeId,
    apiKey,
    mode: 'test',
    connectionId: 'books',
    generation: 'v1',
    orders,
    routes: [
      { methodId: 'BTC-CHAIN', network: 'regtest' },
      { methodId: 'BTC-LN', network: 'regtest' },
    ],
  });
}
```

Add one route for each payment method the seller wants to offer, using the method ID the store reports. A method from a
plugin works the same way as a built-in one. Add `assetId` when two methods would otherwise look alike. The invoice
requests only the methods in `routes`, and the buyer sees a method only when the store has it switched on.

## Handle checkout requests

Serve a JSON POST endpoint at `/api/checkout/btcpayserver`. Validate `version: 1`, the buyer’s session and each action.
Return the SDK result as JSON with `Cache-Control: no-store`.

| Action   | What your endpoint does                                                                                                                                                                                                               |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `create` | Check `productId` and any optional `routeId` against your catalog. Bind the buyer’s `retryKey` to one purchase and one approved connection before calling `server.create({ orderId, orderToken, amount: '24.00', currency: 'USD' })`. |
| `select` | Look up the purchase and its original connection from the private token. Call `server.selectMethod(orderId, orderToken, methodId)`. The SDK activates the method if needed and saves the buyer’s choice.                              |
| `status` | Resolve the same purchase and call `server.status(orderId, orderToken)`.                                                                                                                                                              |

Generate a unique opaque order ID and a separate unpredictable order token on your server. Keep tokens out of URLs and
logs. Reuse the same terms and identifiers on retries. Keep the original connection and key generation available for open
orders, even after key rotation. Two servers can issue the same invoice ID.

Implement `orders.load(orderId)` to return the saved order or `null`. Write the whole order atomically in
`orders.save(order, expectedRevision)`. A null revision allows only a new row. Otherwise update only if the stored revision
matches. Return `true` only when the write succeeds. After an uncertain create, `server.recover(orderId)` looks for one
matching invoice. If you see `CREATE_UNRESOLVED`, keep the order on hold while you reconcile it.
An explicit 4xx refusal returns `CREATE_REFUSED` and blocks further attempts on that order. Check the
store and the order before allowing a new purchase. A price that would change when passed to the payment
manager fails with `PRICE_PRECISION_LOSS` before the order is saved. Keep using the exact decimal strings
for accounting.

## Show the buyer’s choices

Use one provider instance per purchase. Supply the saved retry key and a renderer for your existing checkout.

```ts
import {
  createBTCPayServerProvider,
  paymentFrameUrl,
  type BTCPayCheckout,
} from '@aquarian-metals/coin-moebius-btcpayserver';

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

For `choose`, list `methods` and pass the selected ID to `choose`. For `pay`, open the seller’s BTCPay checkout for
the chosen coin. `paymentFrameUrl(view.payment)` gives the address to load in a frame over your page, and
`view.payment.url` is the same checkout as a full page for a new tab. BTCPay draws the amount, the QR code and the
wallet link. The frame posts `loaded` when it is ready, an object with a `status` when the payment moves, and `close`
when the buyer closes it. Accept those messages only from the BTCPay origin and from that frame. Call `refresh` after
each one, and on a timer while the state is `pay` or `checking`. Close the frame on `review`, `expired` or `settled`.
The payment manager’s `initiate` also supports pending and error callbacks. Use `onState` for the checkout steps.

To make BTCPay’s checkout look like yours, the seller sets a custom style sheet on the store in BTCPay
(**Settings → Checkout Appearance**). A plugin that draws its own payment step may not follow every rule in that file.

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

The verifier checks `BTCPay-Sig` against the raw body, then reads the bound invoice again. You trust the connected
server to report payment. Ignore `null` events and hold delivery on errors. Only `success` can authorize delivery. It
requires a settled invoice whose paid amount equals the order price. Unpaid expiry maps to `failed`. Other states
return `pending`. An on-time partial payment stays in `checking`. A late payment, an overpayment, a refund, a manual
settlement or an archived invoice moves the order to `review`. Read the exact price from `metadata.exactAmount`. When
one method received the funds, `metadata.methodId`, `metadata.payCurrency` and `metadata.payAmount` say which coin the
buyer paid with and how much.

A held order stays held in your order store. Later notifications and status checks leave the hold in place. Your server
can also call `server.holdForReview(orderId, invoiceId)`. Keep held orders out of automated delivery. Have the seller
reconcile the invoice and transfers before recording a manual decision separately. If an update fails, keep it queued
for retry and do not acknowledge it as handled.

Track `metadata.originalDeliveryId` per connection and generation to recognize retries. In one database transaction,
check the saved order is still settled, record the sale and queue delivery once per order. A browser callback or a
second signed event must never release a second copy. Recheck missed updates on the server with
`server.recheck(orderId, invoiceId)`.

## Methods from plugins

BTCPay Server takes the payment, so a coin added by a plugin needs no extra code here. Test each plugin on the
seller’s own server before offering it: make a test purchase, pay it, and check that the invoice settles and the
checkout shows the right coin. Coin Moebius does not install plugins on your server.
