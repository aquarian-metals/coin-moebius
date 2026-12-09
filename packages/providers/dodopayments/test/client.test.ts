import { describe, it, expect, vi } from 'vitest';
import { createDodoPaymentsProvider } from '../src/index.js';

/**
 * Tests the client-side `createDodoPaymentsProvider` — checkout-endpoint call,
 * pending callback fire, navigation. The hosted `checkout_url` redirect is
 * stubbed via the `navigate` injection so we can assert it was called with the
 * right URL.
 */

describe('createDodoPaymentsProvider', () => {
	it('POSTs to the configured checkout endpoint and navigates to the returned url', async () => {
		const fetchStub = vi.fn(
			async (_url: RequestInfo | URL, _init?: RequestInit) =>
				new Response(
					JSON.stringify({ url: 'https://checkout.dodopayments.com/abc', paymentId: 'pay_1' }),
					{ status: 200, headers: { 'Content-Type': 'application/json' } },
				),
		);
		const navigateStub = vi.fn();
		const onError = vi.fn();
		const onPending = vi.fn();
		const onSuccess = vi.fn();

		const provider = createDodoPaymentsProvider({
			checkoutEndpoint: 'http://test/api/checkout/dodopayments',
			fetcher: fetchStub,
			navigate: navigateStub,
		});

		await provider.initiate(
			{ productId: 'pro', amount: 9.99, currency: 'USD' },
			{ onSuccess, onError, onPending },
		);

		expect(fetchStub).toHaveBeenCalledTimes(1);
		const [calledUrl, init] = fetchStub.mock.calls[0];
		expect(calledUrl).toBe('http://test/api/checkout/dodopayments');
		const bodyStr = typeof init?.body === 'string' ? init.body : '{}';
		const body = JSON.parse(bodyStr) as Record<string, unknown>;
		expect(body.productId).toBe('pro');
		expect(body.amount).toBe(9.99);
		expect(body.currency).toBe('USD');

		expect(onPending).toHaveBeenCalledTimes(1);
		const pending = onPending.mock.calls[0][0] as { provider: string; status: string };
		expect(pending.provider).toBe('dodopayments');
		expect(pending.status).toBe('pending');
		expect(navigateStub).toHaveBeenCalledWith('https://checkout.dodopayments.com/abc');
		expect(onError).not.toHaveBeenCalled();
		expect(onSuccess).not.toHaveBeenCalled();
	});

	it('includes metadata in the request body when provided', async () => {
		let capturedBody: Record<string, unknown> = {};
		const fetchStub = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
			const bodyStr = typeof init?.body === 'string' ? init.body : '{}';
			capturedBody = JSON.parse(bodyStr) as Record<string, unknown>;
			return new Response(JSON.stringify({ url: 'https://x.example' }), { status: 200 });
		});
		const provider = createDodoPaymentsProvider({
			checkoutEndpoint: 'http://test/checkout',
			fetcher: fetchStub,
			navigate: () => undefined,
		});

		await provider.initiate(
			{ productId: 'p', amount: 1, currency: 'USD', metadata: { ref: 'abc' } },
			{ onSuccess: () => undefined, onError: () => undefined },
		);

		expect(capturedBody.metadata).toEqual({ ref: 'abc' });
	});

	it('calls onError when the checkout endpoint returns non-2xx', async () => {
		const fetchStub = vi.fn(async () => new Response('{}', { status: 500 }));
		const navigateStub = vi.fn();
		const onError = vi.fn();

		const provider = createDodoPaymentsProvider({
			checkoutEndpoint: 'http://test/checkout',
			fetcher: fetchStub,
			navigate: navigateStub,
		});

		await provider.initiate(
			{ productId: 'p', amount: 1, currency: 'USD' },
			{ onSuccess: () => undefined, onError },
		);
		expect(onError).toHaveBeenCalledOnce();
		expect(navigateStub).not.toHaveBeenCalled();
	});

	it('falls back to an empty paymentId and empty metadata when the response omits them', async () => {
		const fetchStub = vi.fn(
			async () => new Response(JSON.stringify({ url: 'https://x.example' }), { status: 200 }),
		);
		const onPending = vi.fn();
		const provider = createDodoPaymentsProvider({
			checkoutEndpoint: 'http://test/checkout',
			fetcher: fetchStub,
			navigate: () => undefined,
		});

		await provider.initiate(
			{ productId: 'p', amount: 1, currency: 'USD' },
			{ onSuccess: () => undefined, onError: () => undefined, onPending },
		);
		const pending = onPending.mock.calls[0][0] as { paymentId: string; metadata: object };
		expect(pending.paymentId).toBe('');
		expect(pending.metadata).toEqual({});
	});

	it('succeeds without calling onPending when the callback is not provided', async () => {
		const fetchStub = vi.fn(
			async () =>
				new Response(JSON.stringify({ url: 'https://x.example', paymentId: 'pay_1' }), {
					status: 200,
				}),
		);
		const navigateStub = vi.fn();
		const provider = createDodoPaymentsProvider({
			checkoutEndpoint: 'http://test/checkout',
			fetcher: fetchStub,
			navigate: navigateStub,
		});

		await provider.initiate(
			{ productId: 'p', amount: 1, currency: 'USD' },
			{ onSuccess: () => undefined, onError: () => undefined },
		);
		expect(navigateStub).toHaveBeenCalledWith('https://x.example');
	});

	it('rejects a plain http redirect unless it points at this machine', async () => {
		const run = async (url: string) => {
			const onError = vi.fn();
			const navigate = vi.fn();
			const provider = createDodoPaymentsProvider({
				checkoutEndpoint: 'http://test/checkout',
				fetcher: vi.fn(async () => new Response(JSON.stringify({ url }), { status: 200 })),
				navigate,
			});
			await provider.initiate(
				{ productId: 'p', amount: 1, currency: 'USD' },
				{ onSuccess: () => undefined, onError },
			);
			return { onError, navigate };
		};
		const remote = await run('http://pay.example/checkout');
		expect(remote.navigate).not.toHaveBeenCalled();
		expect((remote.onError.mock.calls[0][0] as Error).message).toContain('not allowed');
		const local = await run('http://localhost:4242/checkout');
		expect(local.navigate).toHaveBeenCalledWith('http://localhost:4242/checkout');
	});

	it('rejects redirect URLs with non-http(s) schemes', async () => {
		const fetchStub = vi.fn(
			async () => new Response(JSON.stringify({ url: 'javascript:alert(1)' }), { status: 200 }),
		);
		const onError = vi.fn();
		const onPending = vi.fn();
		const provider = createDodoPaymentsProvider({
			checkoutEndpoint: 'http://test/checkout',
			fetcher: fetchStub,
			navigate: () => undefined,
		});

		await provider.initiate(
			{ productId: 'p', amount: 1, currency: 'USD' },
			{ onSuccess: () => undefined, onError, onPending },
		);
		expect(onError).toHaveBeenCalledOnce();
		expect(onPending).not.toHaveBeenCalled();
		const err = onError.mock.calls[0][0] as Error;
		expect(err.message).toContain('not allowed');
	});

	it('calls onError when the response omits the redirect url', async () => {
		const fetchStub = vi.fn(
			async () => new Response(JSON.stringify({ status: 'ok' }), { status: 200 }),
		);
		const onError = vi.fn();

		const provider = createDodoPaymentsProvider({
			checkoutEndpoint: 'http://test/checkout',
			fetcher: fetchStub,
			navigate: () => undefined,
		});

		await provider.initiate(
			{ productId: 'p', amount: 1, currency: 'USD' },
			{ onSuccess: () => undefined, onError },
		);
		expect(onError).toHaveBeenCalledOnce();
		const err = onError.mock.calls[0][0] as Error;
		expect(err.message).toContain('missing `url`');
	});
});
