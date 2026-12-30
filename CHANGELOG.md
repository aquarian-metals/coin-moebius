# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).
Each package has its own version. Only packages that change get a new release.

## Crypto Direct 1.2.0 — 2026-12-30

- **Zano.** Add `asset: 'ZANO'` to show the exact ZANO amount, an address made for the order and a wallet link. Your server verifies signed Zano payment updates the same way it verifies the other coins.
- **Freedom Dollar.** Add `asset: 'FUSD'` to take Freedom Dollar on Zano. The wallet link names the coin by its Zano asset ID.
- Zano testing uses `testnet`, the default for both coins. To accept real payments, choose `mainnet` in both the checkout and the verifier.
- Bitcoin, Monero and Ethereum checkouts need no changes.

## Crypto Direct 1.1.0 — 2026-12-24

- **Monero.** Add `asset: 'XMR'` to show the exact XMR amount, a subaddress and a wallet link. Your server verifies signed Monero payment updates the same way it verifies Bitcoin ones.
- Private Monero testing uses `stagenet`, the default for `XMR`. To accept real Monero, choose `mainnet` in both the checkout and the verifier.
- **Ethereum.** Add `asset: 'ETH'`, `'USDC'`, `'USDT'`, `'DAI'`, `'PAXG'` or `'XAUT'` to show the exact amount and a transaction the buyer's wallet can send. Every coin can use one receiving address, and each order carries a reference your monitor matches.
- Ethereum testing uses `sepolia`, the default for `ETH` and `USDC`. To accept real payments, choose `mainnet` in both the checkout and the verifier. The other four coins are on `mainnet` only.
- Bitcoin checkouts need no changes.

## Coin Moebius 4.9.0, Crypto Direct 1.0.0 and BTCPay Server 2.0.0 — 2026-12-22

### Crypto Direct

- Connect your own Bitcoin checkout and payment monitor. The browser shows the exact BTC amount, address and wallet link. Your server can verify signed payment updates.
- Private Bitcoin testing is the default. To accept real Bitcoin, choose `mainnet` in both the checkout and the verifier. Each checks that the payment uses the selected network.
- Install `@aquarian-metals/coin-moebius-crypto-direct` to use the optional provider. Coin Moebius 4.9.0 adds `./crypto-direct` and `./crypto-direct/server`. Your service still checks the order and decides when to deliver.

### BTCPay Server

- Buyers choose a coin and open the seller’s BTCPay checkout for the amount, QR code and wallet link. Add a plugin coin by listing its payment method ID in `routes`.
- A settled order reports the payment method, coin and amount paid.
- **Breaking changes.** The `instructions` state becomes `pay` and includes the BTCPay checkout link. Routes now take only `methodId`, `network` and an optional `assetId`. This release removes `server.inventory`, `createGrinExchange`, `decodeZanoDestination`, `verifyBeamAccess` and the Beam and Pirate Chain profiles.
- Coin Moebius 4.9.0 accepts BTCPay Server 2.0.0 through `./btcpayserver`.

## BTCPay Server 1.1.0 — 2026-12-15

- **Easier BEAM payments.** Connect BeamPay directly, keep control of your wallet and choose when payments are confirmed.
- **More reliable Pirate Chain payments.** Customers can receive their purchases automatically even when a payment notification is missing the order ID.

## Coin Moebius 4.8.0 and BTCPay Server 1.0.0 — 2026-12-14

### BTCPay Server checkout

- Sellers can connect their own BTCPay Server. Buyers choose a payment method and see the exact amount and payment instructions in the seller’s checkout.
- The server checks signed payment updates against the store and invoice. A repeated update points to the same order so the seller can avoid sending a second copy.
- Install `@aquarian-metals/coin-moebius-btcpayserver` to use the new provider. The main SDK also exposes it through `./btcpayserver` and `./btcpayserver/server`. Available payment methods depend on the seller’s store, plugins and checkout configuration.

## [4.7.0] — 2026-12-14

### Node.js requirements

- Use Node.js 22.24.0, 24.24.0 or 26.15.0, or a newer release in the same line. These versions include the December security fixes. npm warns if you install the SDK on an older version.

### Payment status and checkout

- `createStatusSubscriber` now stops checking when a payment fails, is refunded or is disputed. If you provide `onFailed`, it runs once with the payment record. If you used `onTimeout` for these outcomes, move that handling to `onFailed`.
- Stripe, PayPal, Square, Coinbase Business, Dodo Payments, MakePay and NOWPayments now check the checkout link before calling `onPending`. An invalid link no longer triggers a pending payment notice.

### New exports

- `coin-moebius` and `coin-moebius-core` now export six helpers for checking links, reading headers, signing data, comparing strings and encoding bytes. They are `assertSafeRedirectUrl`, `headerValue`, `hmacSign`, `timingSafeStringEqual`, `bytesToBase64` and `bytesToHex`.

## [4.6.0] — 2026-12-05

### Requirements

- Every package now asks for Node.js 22.23.5, 24.22.3 or 26.13.1 or newer in its line, the first releases with Node's November 2026 security fixes. npm warns when a package is installed on an older Node, including 18 and 20, which no longer get security fixes.

## [4.5.3] — 2026-11-25

### Payment verification and delivery

- PayPal subscription renewals now report the amount paid and keep the subscription active.
- Bitcoin, Bitcoin Cash, Monero and Zano observers now include the receiver's reason when a webhook is refused.

## [4.5.2] — 2026-11-19

### Payment verification and delivery

- Stripe keeps a completed checkout pending until the payment qualifies for delivery. Merchants accepting delayed methods should enable both asynchronous Checkout payment events.
- Checkout examples use the merchant catalog for prices, match webhook results to a stored order, and require a private signing key for each configured self-hosted receiver. Update copied examples separately from installed packages.
- Cryptomus and Authorize.Net payment evidence, manual receipts, MakePay cancellation handling and the provider starter now use the stricter rules described in [the payment security review](docs/payment-security-review.md). Configure the Authorize.Net account currency when it differs from USD.
- A retried self-hosted payment can finish granting access after a worker restart. The merchant's grant operation must enforce one entitlement per order in durable storage.

## [4.5.1] — 2026-10-28

### Fixed

- **A short Bitcoin, Bitcoin Cash, Monero, or Zano payment that is topped up now settles.** Once an indexer had reported an order as `partial`, it stopped looking at that order, so the rest of the money, which every checkout screen tells the buyer to send to the same address, landed in the merchant's wallet and was never reported. The store was never told to deliver. The indexers now keep watching a partial order and report `success` when the confirmed total reaches the invoice.
- **The Bitcoin Cash server entry loads its key library only when the creator first hands out an address.** The library compiles its hashing and key code as WebAssembly the moment it is imported, and some JavaScript runtimes refuse WebAssembly compiled at run time, so a program that only verifies webhooks could not import the entry at all. The verifier and `computeBitcoinCashSignature` now load without it. A bad xpub is reported on the first checkout instead of when the creator is made.

## [4.5.0] — 2026-10-28

### Added

- **`@aquarian-metals/coin-moebius-bitcoin-cash`**, the self-hosted Bitcoin Cash provider. No third-party gateway, no custodial keys. The merchant runs `bitcoind` and a small indexer; the package supplies the browser provider, the server-side creator (a fresh address per checkout, labeled with its payment id in the wallet), the webhook verifier, and the indexer factory (`.tick()`, `.start()`, `.status()`). Speaks `bitcoind`'s JSON-RPC with HTTP Basic auth. Settles on six confirmations by default, reports the payment as `pending` from the moment it reaches the network, never counts a transaction the node reports as conflicted, and asks the node directly before failing an expired invoice, so money that landed outside the lookback window is never reported missing. Guide in `docs/self-hosted-bitcoin-cash.md`, with a regtest recipe for trying it without real money; copy-paste deployment in `examples/static-site-demo/bitcoin-cash/`. Two checkouts that reach the node at the same moment never get the same address: the creator reads the label back after it imports an address and moves on if another checkout got there first.

### Fixed

- **A Monero or Zano payment is never settled when the stored invoice has lost its amount.** Both indexers read a missing `atomicAmount` as zero, so any payment counted as paid in full, and a webhook handler that replaced the stored order with the event left the order that way. Both now refuse to settle such an order and report why. A whole-number `atomicAmount` handed back by a store as a number is read as the same amount.
- **A confirmed, full Monero or Zano payment settles even while another transfer to the same invoice is unconfirmed.** Settlement waited for every transfer, so one tiny unconfirmed transfer held a paid order open indefinitely. A full amount that has already confirmed now settles; a short payment still waits for every transfer before it is called `partial`.
- **The Monero and Zano verifiers refuse a message for another provider.** A signature only proves who signed, so a secret reused across indexers let another provider's message verify as a Monero or Zano payment.
- **The Monero and Zano indexers give up on a wallet call or webhook delivery after 30 seconds** (`requestTimeoutMs`). A wallet that never answered held the single tick open for good.
- **Checkout metadata can no longer seed the fields the indexers own.** `confirmations`, `txHash`, `receivedAtomic`, and Zano's `otherAssets` passed in at checkout were stored as if the indexer had written them, which silenced the progress webhooks. They are dropped at checkout.
- **A late payment on an expired Monero or Zano invoice settles even when the store cannot claim announcements.** The fallback only let a `pending` invoice through, so money that arrived after the `failed` webhook was never announced.
- **The invoice amount survives a webhook handler that overwrites the stored order with a `failed` event.** The settle and late-payment webhooks now take `invoiceAmount` from the stored invoice, not from whatever the record's `amount` became.
- **A Monero or Zano invoice whose money landed outside the lookback window is never failed.** Before an invoice is failed, the Monero indexer asks the wallet for that subaddress's transfers and the Zano indexer asks for that payment id's payments; money found there keeps the invoice open and logs a warning to raise the lookback. The Monero expiry sweep reads the store's open invoices (`listPending`) instead of every labeled subaddress in the wallet, so a tick no longer grows with the shop's history.
- **Monero payment ids carry a random part.** They were built from the checkout time and `Math.random`, so two checkouts in the same millisecond could collide and a buyer could guess another buyer's id. They now end in sixteen hex characters from the platform's cryptographic random source.

### Changed

- **Monero and Zano webhooks name the product** (`productId` on the payload).
- **The Monero and Zano guides, READMEs, and examples take the price from the merchant's own product list, never from the request.** The checkout code they showed passed the browser's `amount`, `currency`, and (Zano) `assetId` straight to the creator, so a buyer could change the price to anything, or name an asset of their own, and be shipped the product. Every checkout example now looks the product up and returns 404 for one it does not know.

## [4.4.1] — 2026-10-27

### Fixed

- **A Bitcoin payment is never settled when the stored invoice has lost its amount.** The indexer read a missing `atomicAmount` as zero, so any payment counted as paid in full. The guide's webhook handler replaced the stored order with the event, which drops that amount, and a webhook whose reply was lost after the handler saved left the order that way. A dust payment then unlocked the product. The indexer now refuses to settle such an order and reports why, and the guide's and the example's handlers merge the event into the order instead of replacing it.
- **A confirmed, full Bitcoin payment settles even while another output to the same address is unconfirmed.** Settlement waited for every output, so a tiny low-fee payment from anyone who could see the address held a paid order open indefinitely. A full amount that has already confirmed now settles; a short payment still waits for every output before it is called `partial`.
- **The Bitcoin verifier refuses a message for another provider.** A signature only proves who signed, so a secret reused across indexers let another provider's message verify as a Bitcoin payment.
- **The Bitcoin indexer gives up on a node call or webhook delivery after 30 seconds** (`requestTimeoutMs`). A server that never answered held the single tick for minutes per attempt.

### Changed

- **Bitcoin webhooks name the product** (`productId` on the payload and on the event's metadata), and the guide's webhook handler hands `fulfill` the whole stored order, so fulfillment knows what was bought and anything attached at checkout.
- **The Bitcoin guide covers moving or rebuilding the shop wallet.** A wallet made fresh from the same descriptor starts its addresses over and hands old orders' addresses to new buyers. The guide now says to back the shop wallet up and restore it, or to import with `next_index` past the last address used.
- **Safer Bitcoin deployment files.** The Docker Compose file gives the node a hashed `rpcauth` instead of a plain password on its command line, pins the indexer's packages and skips their install scripts, and mounts only the indexer's own files. The systemd unit runs the indexer as its own user, not the node's, and no longer fails to start when its log folder is missing. The guide's webhook handler never moves a paid order back to waiting.

## [4.4.0] — 2026-10-27

### Added

- **`@aquarian-metals/coin-moebius-bitcoin`**, the self-hosted Bitcoin provider. No third-party gateway, no custodial keys. The merchant runs `bitcoind` and a small indexer; the package supplies the browser provider, the server-side creator (a fresh address per checkout, labeled with its payment id in the wallet), the webhook verifier, and the indexer factory (`.tick()`, `.start()`, `.status()`). Speaks `bitcoind`'s JSON-RPC with HTTP Basic auth. Settles on one confirmation by default, reports confirmation progress as `pending` webhooks, never counts a transaction the node reports as conflicted, and asks the node directly before failing an expired invoice, so money that landed outside the lookback window is never reported missing. Guide in `docs/self-hosted-bitcoin.md`, with a regtest recipe for trying it without real money; copy-paste deployment in `examples/static-site-demo/bitcoin/`.

## [4.3.1] — 2026-09-15

### Fixed

- **An expired invoice whose money turns up later now settles instead of being ignored.** Expiry marked an invoice `failed`, and the indexer skipped any record already in a terminal state, so a payment that confirmed after the window closed was never seen and never reported. On a congested chain that is an ordinary Tuesday, and the buyer was being told to start over, which is how somebody pays twice. `failed` is no longer treated as terminal by the watcher: a late payment is matched, announced, and settles as a normal sale. Both Zano and Monero.

## [4.3.0] — 2026-09-14

### Changed

- **A quote is rounded to six significant digits rather than six decimal places, and Monero is rounded too.** A fixed count of decimal places cannot be right for every coin, because the last place is worth whatever the coin is worth. Six decimals of ZANO is a hundredth of a cent, which is nothing. Six decimals of a coin priced like Bitcoin is about eight cents, and on a five dollar sale that rounds the buyer up by more than one percent. It fails the other way too: on a small invoice in an expensive coin, most of those six places are leading zeros and the real digits fall off the end.

  Counting significant digits scales on its own. One rule reads `1.62075` on ZANO and `0.0000633` on something expensive, and it holds the same relative accuracy however small the invoice is. The coin's own precision is still the ceiling, so Freedom Dollar's four places are untouched.

  Monero had no rounding at all and quoted the raw conversion, so a ten dollar order asked the buyer for `0.066666666667`. It now uses the same rule and asks for `0.0666667`. Rounding stays **up** on both rails, so the merchant is never left a fraction short.

## [4.2.3] — 2026-09-14

### Changed

- **A Zano quote is rounded up to six decimal places.** ZANO carries twelve, so an exact conversion reached the buyer as `1.62074554295` for a ten dollar order. Nobody can check or retype that, and the trailing digits are false precision on a rate that moves while they read it. Quotes now stop at six places, or at the asset's own precision when that is coarser, so Freedom Dollar's four are untouched.

  Rounding is always **up**. Down would leave the merchant a fraction short on every order, and a buyer sending the displayed figure would land on `partial`. Up costs a rounding error far below a cent. The atomic amount, the wallet link, and the settlement check all use the rounded figure, so the number shown is exactly the number that settles.

## [4.2.2] — 2026-09-14

### Fixed

- **The Zano provider could not authenticate to a wallet at all.** The access token was encoded base64url, the way a JWT normally is. Zano's `simplewallet` decodes it with a plain base64 decoder, so any token carrying a `-` or a `_` came back `401 Invalid input: not within alphabet`. A signature is 32 random bytes, so almost every token carried one, and almost every call failed. Nothing worked: no address could be minted, no payment could be seen. The token is now standard base64, padding included. Verified against `simplewallet v2.2.1.506`, where the same request returns 200 signed this way and 401 signed the old way.

  The existing test normalized both alphabets before decoding, so it passed either way and never saw this. It now asserts the wire format, and new tests check fifty consecutive tokens for a base64url character and for the padding a strict decoder needs.

## [4.2.1] — 2026-09-14

No code changes. Every package is identical to 4.2.0.

This release exists to put the whole family back on one version number. During
the 4.2.0 publish, npm accepted `@aquarian-metals/coin-moebius-nowpayments` and
then stranded it in its own staging step: the version never appeared on the
registry, and it can never be uploaded again, because npm refuses a second
publish at a version it has already staged. That left fifteen packages at 4.2.0
and one at 4.1.0.

Nothing was broken for anyone installing. No package depends on the NOWPayments
package, and its 4.1.0 remained installable throughout. What broke was the
promise the release tooling makes, that one version number describes the whole
family, so `npm run check:sync` had no true answer to give.

If you are on 4.2.0, there is no reason to move except to keep that promise
true. `4.2.0` of the NOWPayments package does not exist and never will.

## [4.2.0] — 2026-09-14

### Added

- **`@aquarian-metals/coin-moebius-zano`**, the self-hosted Zano provider. No third-party gateway, no custodial keys. The merchant runs `zanod` + `simplewallet` in RPC mode and a small indexer; the package supplies the browser provider, the server-side creator (an integrated address with a fresh 8-byte payment id per checkout), the webhook verifier, and the indexer factory (`.tick()`, `.start()`, `.status()`). Pays in ZANO or in any Zano asset the merchant accepts; Freedom Dollar ships as `FREEDOM_DOLLAR_ASSET_ID`, and an asset's decimals are read from the merchant's own wallet at checkout, never from a table. Money that arrives on a payment id in the wrong asset is reported on the webhook as `otherAssets` and never credited. Speaks the wallet's JWT auth (`jwtSecret` on the creator and indexer). Guide in `docs/self-hosted-zano.md`; copy-paste deployment in `examples/static-site-demo/zano/`; the static-site demo gains offline Zano and Freedom Dollar tiles behind `ZANO_MOCK=true`.
- **Optional `PaymentStore.listPending(provider)`** in `@aquarian-metals/coin-moebius-server`. A Zano wallet keeps no record of the payment ids it hands out, so the store is the only list of open invoices; the Zano indexer uses this method, when present, to announce unpaid invoices `failed` at `expiresAt`. Existing stores keep satisfying the interface without changes. `createMemoryStore` implements it.
- **Optional `PaymentStore.unmarkStatusAnnounced(paymentId, status)`** in `@aquarian-metals/coin-moebius-server`, the inverse of `markStatusAnnounced`. An indexer calls it when it won the claim to announce a payment but could not deliver the webhook, so the announcement is retried on the next tick instead of being lost. Optional, so existing stores are unaffected; a store that implements `markStatusAnnounced` should implement this one too. `createMemoryStore` implements it.
- **Confirmation progress from the self-hosted Monero indexer.** The indexer used to compute a payment's confirmation count on every sweep and stay silent until that payment settled, which left a buyer watching a checkout with nothing to read. It now POSTs a `status: 'pending'` webhook while the payment gathers confirmations, and the payment record stays `pending` throughout: this announces progress, it never decides an outcome. Delivery is bounded by the count itself. The last announced count is stored on the record, so a sweep that finds nothing new posts nothing, and an indexer catching up after downtime sends one webhook rather than one per block it missed.
- **`MoneroWebhookPayload.requiredConfirmations`.** The indexer now reports how many confirmations a payment needs alongside how many it has, so a checkout can show "3 of 10" instead of a bare count. Named to match the existing `requiredConfirmations` option on `MoneroIndexerConfig`. Optional on the wire, so a hand-written indexer built against an earlier version still compiles and still delivers; consumers should render a count with no target rather than assuming one is present.

### Fixed

- **A failed webhook no longer loses a real payment.** Both self-hosted indexers claim the right to announce a settlement before they deliver it, so that two indexers cannot announce the same thing twice. A delivery that then failed used to spend the claim anyway: the money was on the chain and confirmed, no later tick would retry, and the merchant was eventually told at expiry that nothing had arrived. A claim that is not delivered is now handed back, so the next tick tries again. Stores that implement `markStatusAnnounced` were the ones affected; stores without it already retried.
- **The amount shown to a Zano buyer is now the amount that settles the invoice.** The quote came from the rate calculation while the invoice required that amount rounded up to the asset's smallest unit, so the modal could print more decimal places than the asset carries. A buyer whose wallet truncated those extra places, or who typed the number by hand, underpaid and got a partial. Every amount is now read back from the atomic value, and the modal prints it as an exact decimal string. Freedom Dollar felt this most, at four decimal places.
- **A wallet reply carrying an awkward number no longer stops the Zano indexer.** Wallet replies are pre-scanned so 64-bit amounts survive `JSON.parse`. The scanner looked only at what followed a run of digits, so the tail of a long decimal, or the digits after a minus sign, were quoted mid-number and the result would not parse. Every wallet call goes through that scanner, so one such reply threw on every tick from then on and the indexer went quiet for good.
- **The Zano checkout modal validates every field it renders.** `assetAmount`, `decimalPoint`, and `expiresAt` were used but never checked, so a checkout endpoint that omitted one showed the buyer the word `undefined` where the amount belongs, or `NaN minutes` on the expiry line.

### Changed

- **`MoneroWebhookPayload.status` accepts `'pending'`** in addition to the terminal `'success'`, `'partial'`, and `'failed'`. The verifier already passed the value straight through, so this widens a type rather than changing behavior. Consumers that switch on the status should handle `'pending'` as "on the chain, still settling" and keep polling; `createMoneroVerifier()` maps it to a `PaymentResult` carrying the invoice amount, with the observed confirmation count on `metadata.confirmations`.

## [4.1.0] — 2026-06-18

### Added

- **`@aquarian-metals/coin-moebius-makepay`**, the MakePay provider. MakePay creates a hosted checkout link, the buyer pays on MakePay's page in any of 70+ coins, and the money settles straight to the merchant's own wallet — MakePay never holds it. A signed webhook reports the result back.
- **`createDodoSubscriptionCheckout()`** in `@aquarian-metals/coin-moebius-dodopayments/server`. Opens a Dodo-hosted recurring checkout, so Dodo joins Stripe and PayPal as a rail where the buyer manages their own subscription in the provider's portal. Subscription-creation calls live in the provider package, never in the vendor-neutral core.

## [4.0.1] — 2026-06-06

### Fixed

- Packaging and CI only: the lockfile is pinned to npm 11 so `npm ci` resolves vitest 4's nested `vite`/`esbuild` the same way local development does. No runtime change in any package.

## [4.0.0] — 2026-06-06

### Added

- **Recurring-billing event support across the SDK.** New `SubscriptionEvent` interface and `SubscriptionEventType` union in `@aquarian-metals/coin-moebius-core` covering `subscription.created`, `subscription.renewed`, `subscription.payment_failed`, `subscription.canceled`, and `subscription.updated`. Provider verifiers now emit these events alongside one-time payment events, normalized through the same dispatch path. Stripe ships first; PayPal, Square, and Authorize.net follow.
- **`WebhookEvent` discriminated union.** Every provider's `verify()` now returns `WebhookEvent | null` instead of `PaymentResult | null`. The union is `{ kind: 'payment' } & PaymentResult` or `{ kind: 'subscription' } & SubscriptionEvent`. Branch on `event.kind` to narrow, or use the new `asPayment(event)` / `asSubscription(event)` helpers.
- **`getStripePortalUrl()` helper** in `@aquarian-metals/coin-moebius-stripe/server`. Returns a Stripe-hosted Customer Portal URL so buyers can cancel, update cards, and download receipts inside Stripe's UI — no portal page to host yourself. Pass `{ secretKey, customerId, returnUrl }`.
- **Stripe subscription event mapping.** `createStripeVerifier()` now recognizes `customer.subscription.created`, `customer.subscription.updated`, `customer.subscription.deleted`, `invoice.payment_succeeded` (cycle), and `invoice.payment_failed`, mapping them to the normalized event types above. Subscription-mode `checkout.session.completed` is intentionally skipped to avoid double-counting signups (the canonical signup event is `customer.subscription.created`).
- **PayPal subscription event mapping.** `createPaypalVerifier()` recognizes `BILLING.SUBSCRIPTION.ACTIVATED`, `BILLING.SUBSCRIPTION.UPDATED`, `BILLING.SUBSCRIPTION.SUSPENDED`, `BILLING.SUBSCRIPTION.CANCELLED`, `BILLING.SUBSCRIPTION.PAYMENT.FAILED`, and `PAYMENT.SALE.COMPLETED` (with `billing_agreement_id` set). The merchant's opaque buyer ID lands on the event's `metadata.customerRef` when passed via PayPal's `custom_id`.
- **Square subscription event mapping.** `createSquareVerifier()` recognizes `subscription.created`, `subscription.updated`, `subscription.canceled`, `subscription.deactivated`, `invoice.payment_made` (with `subscription_id` set), and `invoice.scheduled_charge_failed`.
- **Authorize.Net ARB event mapping.** `createAuthorizenetVerifier()` recognizes the seven ARB subscription event types plus `net.authorize.payment.authcapture.created` with a `subscriptionId` field as the renewal signal.
- **`getPaypalPortalUrl()`, `getSquarePortalUrl()`, `getAuthorizenetPortalUrl()` helpers** alongside the existing `getStripePortalUrl()`. PayPal returns the buyer's autopay page; Square and Authorize.Net return the merchant dashboard URL since neither provider exposes a buyer-facing portal for subscriptions.
- **`docs/subscriptions.md`** — full walkthrough of the pass-through subscriptions model: event lifecycle, normalized event shape, narrowing helpers, hosted portal flow, and per-provider support matrix.

### Changed

- **`Verifier` return type widened to `Promise<WebhookEvent | null>`.** Existing consumers that read `result.status` directly need to add a discriminator check (`if (result.kind === 'payment') …`), or wrap the call with `asPayment()` for backwards-compatible narrowing. Runtime behavior for one-time payment flows is unchanged — payment events are now wrapped with `kind: 'payment'`, with no other shape changes. See `MIGRATION.md` section 8.
- **`SubscriptionEvent.customerRef` carries the provider's customer id** (Stripe's `cus_…`, etc.) when the provider includes one on the event. The SDK does not store anything itself — it just passes what the provider sent. Consumers decide what to persist; the SDK doesn't impose a privacy posture.

## [0.2.0] — 2026-05-12

### Added

- **`@aquarian-metals/coin-moebius-manual`** — manual / async payment provider for Goldbacks, cash in mail, wire transfer, personal check, barter, and any other "I'll confirm receipt by hand" payment method. Browser entry renders a default modal with mailing instructions and a reference code; the `./server` subpath exposes a reference-code generator and the `pending_manual` → `succeeded` / `manual_canceled` / `manual_expired` state machine. No signature verifier — manual confirmations come from authenticated dashboard clicks, not external webhooks.

### Changed (breaking)

- **Renamed `@aquarian-metals/coin-moebius-monero-cryptomus` → `@aquarian-metals/coin-moebius-cryptomus`** along with the provider id (`monero-cryptomus` → `cryptomus`), factory function (`createMoneroCryptomusProvider` → `createCryptomusProvider`), config type (`MoneroCryptomusConfig` → `CryptomusConfig`), and all error-message prefixes. The package routes any Cryptomus-supported coin, not just Monero — the original name was misleading.
- **Cryptomus client now forwards `options.currency` to the backend create-endpoint** instead of hardcoding `'XMR'`. The `PaymentResult` returned to the SDK callback now reports the actual requested currency. The `metadata.amountXMR` field was renamed to `metadata.cryptomusAmount`.
- **`CryptomusCreateInput.currency` is now required** (was optional with `'XMR'` default). Callers must specify the coin explicitly.
- **`@aquarian-metals/coin-moebius-server`'s `registerVerifier` and `verify` top-level functions removed in favor of `createVerifierRegistry()`.** The previous API used module-level mutable state, which leaked across consumers in multi-tenant runtimes and forced tests to `vi.resetModules()` for isolation. The factory pattern returns an isolated `{ register, verify }` instance per call. See migration note below.

### Migration

**Cryptomus rename:** Find-and-replace `monero-cryptomus` → `cryptomus`, `MoneroCryptomus` → `Cryptomus`, `createMoneroCryptomusProvider` → `createCryptomusProvider` in your integration. Update `package.json` dependencies from `@aquarian-metals/coin-moebius-monero-cryptomus` to `@aquarian-metals/coin-moebius-cryptomus`. If you were not passing `currency` to `createCryptomusCreator`, add `currency: 'XMR'` to preserve the previous default behavior.

**Server registry factory:** Replace `import { verify, registerVerifier } from '@aquarian-metals/coin-moebius-server'` with `import { createVerifierRegistry }`. Create a registry at module load:

```typescript
// Before
import { verify, registerVerifier } from '@aquarian-metals/coin-moebius-server';
registerVerifier('stripe', createStripeVerifier({ ... }));
const result = await verify(req.body, req.headers);

// After
import { createVerifierRegistry } from '@aquarian-metals/coin-moebius-server';
const verifiers = createVerifierRegistry();
verifiers.register('stripe', createStripeVerifier({ ... }));
const result = await verifiers.verify(req.body, req.headers);
```

### Added

- **`@aquarian-metals/coin-moebius-manual`** modal now has jsdom-based test coverage — 12 tests covering ARIA attributes, focus management, button clicks, Escape key, focus restoration, XSS escaping, and the custom-renderer override path.
- **`@aquarian-metals/coin-moebius`** (the re-export alias) now has a smoke test verifying that every symbol from `coin-moebius-core` is reachable through the alias with the same identity.
- **`createVerifierRegistry()` in `@aquarian-metals/coin-moebius-server`** — per-instance verifier registries (replaces the module-level state described above).
- **`createMemoryStore()` in `@aquarian-metals/coin-moebius-server`** — minimal zero-dependency in-memory `PaymentStore` implementation. Useful for tests, prototypes, and getting-started examples. Not production-viable (state is lost on process restart); production consumers implement `PaymentStore` against their own backing store.

### Removed (breaking)

- **Supabase adapter removed from `@aquarian-metals/coin-moebius-server`.** `createSupabaseStore`, `SupabaseStoreConfig`, the `./supabase` subpath export, and the runtime dependency on `@supabase/supabase-js` are all gone. The SDK is strictly vendor-neutral: it ships the `PaymentStore` interface plus a minimal in-memory reference adapter (`createMemoryStore`), and concrete vendor-coupled adapters live in consumers' own code or in separately-published packages. Anyone who needs Supabase persistence implements `PaymentStore` against the Supabase client directly (~30 lines).
- **`PaymentRecord.confirmations` field removed.** The top-level `confirmations?: number` is gone. Provider-specific fields like blockchain confirmation counts now live consistently in `metadata` (where the Cryptomus verifier already puts them). The `PaymentRecord` interface only extends `PaymentResult` with `createdAt`/`updatedAt` server-side timestamps.

### Changed

- **Default checkout endpoints generalized.** `coin-moebius-stripe`'s `sessionEndpoint` defaults to `/api/checkout/stripe` (was `/.netlify/functions/create-stripe-session`); `coin-moebius-cryptomus`'s `createEndpoint` defaults to `/api/checkout/cryptomus` (was `/.netlify/functions/create-cryptomus-payment`). REST-style, vendor-neutral; matches the existing `/api/checkout/manual` default. Netlify users override via the config option to preserve the old paths.

### Documented

- **`PaymentStore` interface** in `coin-moebius-server`'s `types.ts` now has TSDoc covering the contract (`upsert` + `get`), where provider-specific fields go (`metadata`), and how `createdAt`/`updatedAt` interact.
- **`subscribeToStatus` split** between browser (`coin-moebius-core`'s `payments.subscribeToStatus`) and server (`coin-moebius-server`'s `createStatusSubscriber(store)`) — both functions now have TSDoc explaining which environment to pick.
- **Manual provider status mapping** — new README section in `coin-moebius-manual` documenting how the internal four-state machine (`pending_manual`, `succeeded`, `manual_canceled`, `manual_expired`) projects onto the public three-value `PaymentResult.status` enum.
- **Stripe API version policy** — `coin-moebius-stripe`'s `DEFAULT_API_VERSION` constant and `apiVersion` config option now document the quarterly manual-bump cadence (no auto-bumping via Renovate/dependabot — Stripe API changes warrant a manual review against their upgrade guide).

## [0.1.0-beta.1] — 2026-05-08

Initial public beta. Six packages, all under the `@aquarian-metals/` scope, all
publishing under the `beta` dist-tag on npm.

### Added

- **`@aquarian-metals/coin-moebius-core`** — provider-agnostic payment manager
  (`createPaymentManager`), shared `PaymentProvider` / `PaymentResult` /
  `InitiateOptions` types, and a browser-side `subscribeToStatus` poller for
  delayed payments (Monero confirmations, etc.). Browser-safe — no Node imports.
- **`@aquarian-metals/coin-moebius`** — friendly install alias that re-exports
  the core. `npm install @aquarian-metals/coin-moebius` is the recommended
  one-liner.
- **`@aquarian-metals/coin-moebius-server`** — Node-only webhook dispatch
  (`registerVerifier` / `verify`), a `PaymentStore`-backed status subscriber,
  and a Supabase-backed `PaymentStore` reachable at the `./supabase` subpath.
- **`@aquarian-metals/coin-moebius-stripe`** — Stripe provider. Browser entry
  redirects to Stripe Checkout via a configurable `sessionEndpoint`. The
  `./server` subpath verifies webhooks using `webhooks.constructEventAsync`,
  which works on Node, Cloudflare Workers, Deno, and other edge runtimes.
  The Stripe SDK is an _optional_ peer dependency, so browser bundles never
  pull in `node:crypto`.
- **`@aquarian-metals/coin-moebius-monero-cryptomus`** — Monero (via Cryptomus)
  provider. Browser entry posts to a configurable `createEndpoint` you control;
  the API key never ships to the browser. The `./server` subpath exposes
  `createCryptomusCreator` (signs + posts to Cryptomus) and
  `createCryptomusVerifier` (validates incoming webhooks). Both directions use
  the documented `md5(base64(jsonBody) + paymentApiKey)` signature scheme.
- **`@aquarian-metals/coin-moebius-provider-template`** — copy-and-rename
  starter for community providers. `coin-moebius-core` is declared as a peer
  dependency so the template's consumers install it once.

### Tested

- 43 Vitest unit tests across 8 suites cover the manager, status subscriber,
  webhook dispatch, both providers (client + server), and the full
  Cryptomus signature round-trip (creator → verifier).
- GitHub Actions CI (`.github/workflows/ci.yml`) runs the suite on Node 20 and
  22 against every PR and push to `main`.

### Released via

- GitHub Actions release workflow (`.github/workflows/release.yml`) triggered
  on `v*` git tags. Publishes packages in dependency order with npm provenance
  enabled; prerelease versions ship under `beta`, stable versions under
  `latest`.
