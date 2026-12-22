# Crypto Direct

Use your own checkout and payment monitor with the Coin Moebius payment manager. This provider currently supports native Bitcoin on private regtest only. Use disposable test coins. The integration works without a Coin Moebius Cloud account. It has no wallet, key generator, chain scanner or order database.

## Install the optional provider

For local testing, install the packed builds of `@aquarian-metals/coin-moebius-crypto-direct` 1.0.0 and `@aquarian-metals/coin-moebius` 4.9.0 alongside Core 4.7.0. Use `@aquarian-metals/coin-moebius-server` 4.7.0 for the verifier registry. These versions describe the local build. Check npm availability before installing from the registry.

## Browser

Create a new retry key for each checkout attempt. Reuse that key when retrying the same request. The developer controls the page and the endpoint. Use text nodes for the address and amount.

```ts
import { createPaymentManager } from '@aquarian-metals/coin-moebius';
import { createCryptoDirectProvider } from '@aquarian-metals/coin-moebius/crypto-direct';

const direct = createCryptoDirectProvider({
  checkoutEndpoint: '/api/checkout/crypto-direct',
  retryKey: crypto.randomUUID(),
  onInstructions({ amountText, address, uri, expiresAt }) {
    document.querySelector('#amount')!.textContent = amountText + ' BTC on regtest';
    document.querySelector('#address')!.textContent = address;
    document.querySelector<HTMLAnchorElement>('#wallet')!.href = uri;
    document.querySelector('#expiry')!.textContent = new Date(expiresAt).toISOString();
  },
});
const payments = createPaymentManager({ providers: [direct] });
await payments.initiate({ productId: 'shirt', amount: 25, currency: 'USD' });
```

The browser sends JSON with `productId`, `retryKey`, `asset` set to `BTC` and `network` set to `regtest`. Your endpoint authenticates the buyer, prices the product from your catalog and returns the same payment for retries. Reply with those four fields plus the following values.

| Field                   | Meaning                                                                        |
| ----------------------- | ------------------------------------------------------------------------------ |
| `paymentId`             | Your unique payment reference                                                  |
| `amount` and `currency` | The product price as a number and a three-letter uppercase currency code       |
| `address`               | A fresh Bitcoin regtest native SegWit receiving address starting with `bcrt1q` |
| `atomicAmount`          | Positive whole satoshis as decimal text, such as `"50000"`                     |
| `expiresAt`             | The checkout deadline in Unix milliseconds                                     |

Use letters, digits, periods, underscores, colons and hyphens for identifiers. Start with a letter or digit and use at most 128 characters. Extra fields fail validation. The provider builds the wallet link from the validated address and exact amount. Remove the payment prompt at expiry. The payment manager reports pending. A browser callback never authorizes delivery.

## Server

Give the monitor and webhook receiver a dedicated, randomly generated secret of at least 32 characters for this store and environment. Load it on the server from your secret manager. Keep the signing function out of public routes.

Only after your monitor independently confirms the payment and matches the destination and exact amount to your saved order, call `signCryptoDirectNotification(notification, hmacSecret)` from `@aquarian-metals/coin-moebius/crypto-direct/server`. Send the returned `body` unchanged with its `headers`. The signed fields are `provider` set to `crypto-direct`, `status` set to `success`, `paymentId`, `productId`, `amount`, `currency`, `asset`, `network`, `atomicAmount`, `timestamp` in Unix milliseconds, a positive integer `confirmations` and a lowercase 64-digit hexadecimal `txId`. The verifier allows five minutes of clock difference.

```ts
import { createVerifierRegistry } from '@aquarian-metals/coin-moebius-server';
import { createCryptoDirectVerifier } from '@aquarian-metals/coin-moebius/crypto-direct/server';

const registry = createVerifierRegistry();
registry.register('crypto-direct', createCryptoDirectVerifier({ hmacSecret }));
const event = await registry.verify(await request.text(), request.headers, 'crypto-direct');
```

A verified event authenticates the monitor’s report. Your server must compare it with the stored order, apply its confirmation and expiry rules and record delivery atomically by payment ID. Repeated notifications can verify during the five-minute window. Never fulfill the same payment twice. Keep a separate record of the transaction output your monitor matched to prevent counting one payment for multiple orders.
