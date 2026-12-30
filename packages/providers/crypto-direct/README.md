# Crypto Direct

Use your own Bitcoin, Monero, Ethereum or Zano checkout and payment monitor with the Coin Moebius payment manager. Your service sets the price, assigns a receiving address, checks the payment and delivers the order.

## Install the optional provider

Install `@aquarian-metals/coin-moebius-crypto-direct` 1.2.0 with `@aquarian-metals/coin-moebius` 4.9.0. The server example also uses `@aquarian-metals/coin-moebius-server` 4.7.0.

Start with `regtest`, the default private network for disposable test coins. To take real Bitcoin payments, set `network: 'mainnet'` in both the browser provider and server verifier. Serve checkout over HTTPS and use separate signing secrets for each network.

For Monero, add `asset: 'XMR'` to the browser provider. Its default network is `stagenet`, Monero's network for disposable test coins. To take real Monero payments, set `network: 'mainnet'` in both the browser provider and server verifier.

## Browser

Create a new retry key for each checkout attempt. Reuse that key when retrying the same request. The developer controls the page and the endpoint. Use text nodes for the address and amount.

```ts
import { createPaymentManager } from '@aquarian-metals/coin-moebius';
import { createCryptoDirectProvider } from '@aquarian-metals/coin-moebius/crypto-direct';

const direct = createCryptoDirectProvider({
  checkoutEndpoint: '/api/checkout/crypto-direct',
  network: 'regtest',
  retryKey: crypto.randomUUID(),
  onInstructions({ amountText, address, uri, expiresAt, network }) {
    document.querySelector('#amount')!.textContent = amountText + ' BTC on ' + network;
    document.querySelector('#address')!.textContent = address;
    document.querySelector<HTMLAnchorElement>('#wallet')!.href = uri;
    document.querySelector('#expiry')!.textContent = new Date(expiresAt).toISOString();
  },
});
const payments = createPaymentManager({ providers: [direct] });
await payments.initiate({ productId: 'shirt', amount: 25, currency: 'USD' });
```

The browser sends JSON with `productId`, `retryKey`, `asset` set to the chosen coin and the selected `network`. Your endpoint authenticates the buyer, prices the product from your catalog and returns the same payment for retries. Reply with those four fields plus the following values.

| Field                   | Meaning                                                                                          |
| ----------------------- | ------------------------------------------------------------------------------------------------ |
| `paymentId`             | Your unique payment reference                                                                    |
| `amount` and `currency` | The product price as a number and a three-letter uppercase currency code                         |
| `address`               | A fresh native SegWit address for the selected network, `bcrt1q` on regtest or `bc1q` on mainnet |
| `atomicAmount`          | Positive whole satoshis as decimal text, such as `"50000"`                                       |
| `expiresAt`             | The checkout deadline in Unix milliseconds                                                       |

For Monero, `address` is a fresh subaddress for the selected network. It starts with `7` on stagenet or `8` on mainnet. `atomicAmount` is positive whole piconero as decimal text, such as `"67340000000"` for 0.06734 XMR.

For Ethereum, set `asset` to `ETH`, `USDC`, `USDT`, `DAI`, `PAXG` or `XAUT`. `ETH` and `USDC` default to `sepolia`, Ethereum's network for disposable test coins. To take real payments in them, set `network: 'mainnet'` in both the browser provider and server verifier. The other four coins exist on `mainnet` alone, so the provider uses it for them and the verifier needs `network: 'mainnet'`. `address` is your Ethereum receiving address, `0x` followed by 40 hexadecimal digits, and every coin can use the same one. `atomicAmount` is the coin's smallest unit as decimal text, such as `"25000000"` for 25 USDC. Also return `reference`, 32 lowercase hexadecimal digits that you create for this order alone.

The Ethereum instructions carry no wallet link, so `uri` is empty. They carry `transaction` instead, with `chainId`, `to`, `value` and `data` ready for the buyer's wallet to send with `eth_sendTransaction`. The reference travels at the end of `data`, which is how your monitor matches the payment to the order.

For Zano, set `asset` to `ZANO` or to `FUSD` for Freedom Dollar. Both default to `testnet`, Zano's network for disposable test coins. To take real payments, set `network: 'mainnet'` in both the browser provider and server verifier. `address` is an integrated address made for this order alone. It starts with `iZ` and carries the payment ID your monitor matches. `atomicAmount` is the coin's smallest unit as decimal text, such as `"10720000000000"` for 10.72 ZANO or `"250000"` for 25 Freedom Dollar. The wallet link names the coin by its Zano asset ID, so a wallet cannot send the wrong one.

Use letters, digits, periods, underscores, colons and hyphens for identifiers. Start with a letter or digit and use at most 128 characters. Extra fields fail validation. The provider builds the wallet link from the validated address and exact amount. Remove the payment prompt at expiry. The payment manager reports pending. A browser callback never authorizes delivery.

## Server

Give the monitor and webhook receiver a dedicated, randomly generated secret of at least 32 characters for this store and environment. Load it on the server from your secret manager. Keep the signing function out of public routes.

Only after your monitor independently confirms the payment and matches the destination and exact amount to your saved order, call `signCryptoDirectNotification(notification, hmacSecret)` from `@aquarian-metals/coin-moebius/crypto-direct/server`. Send the returned `body` unchanged with its `headers`. The signed fields are `provider` set to `crypto-direct`, `status` set to `success`, `paymentId`, `productId`, `amount`, `currency`, `asset`, `network`, `atomicAmount`, `timestamp` in Unix milliseconds, a positive integer `confirmations` and a lowercase 64-digit hexadecimal `txId`. For Ethereum, `txId` is the transaction hash without its leading `0x`. The verifier allows five minutes of clock difference.

```ts
import { createVerifierRegistry } from '@aquarian-metals/coin-moebius-server';
import { createCryptoDirectVerifier } from '@aquarian-metals/coin-moebius/crypto-direct/server';

const registry = createVerifierRegistry();
registry.register('crypto-direct', createCryptoDirectVerifier({ hmacSecret, network: 'regtest' }));
const event = await registry.verify(await request.text(), request.headers, 'crypto-direct');
```

A verified event authenticates the monitor’s report. Your server must compare it with the stored order, apply its confirmation and expiry rules and record delivery atomically by payment ID. Repeated notifications can verify during the five-minute window. Never fulfill the same payment twice. Keep a separate record of the transaction output your monitor matched to prevent counting one payment for multiple orders.
