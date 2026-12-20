import { strict as assert } from "node:assert";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type {
	ExtensionAPI,
	ProviderConfig,
} from "@earendil-works/pi-coding-agent";
import { afterEach, beforeEach, test } from "vitest";
import extension from "../index.ts";
import { _setAuthPathForTesting } from "../src/auth-storage.ts";

const sharedStateKey = Symbol.for("pi-omlx-picker/shared-state");

function callbacksReturning(...values: string[]) {
	const queue = [...values];
	return {
		onAuth: () => {},
		onDeviceCode: () => {},
		onPrompt: async () => queue.shift() ?? "",
		onSelect: async () => undefined,
	};
}

function jsonResponse(body: unknown): Response {
	return {
		ok: true,
		status: 200,
		statusText: "OK",
		json: async () => body,
		text: async () => JSON.stringify(body),
	} as Response;
}

let dir: string;

beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "pi-omlx-picker-index-"));
	_setAuthPathForTesting(join(dir, "auth.json"));
	delete (globalThis as Record<PropertyKey, unknown>)[sharedStateKey];
});

afterEach(() => {
	_setAuthPathForTesting(undefined);
	rmSync(dir, { recursive: true, force: true });
	delete (globalThis as Record<PropertyKey, unknown>)[sharedStateKey];
});

test("/login with an API key registers authenticated OMLX models", async () => {
	let registered: ProviderConfig | undefined;
	const handlers = new Map<string, () => void>();
	const pi = {
		registerProvider: (_provider: string, config: ProviderConfig) => {
			registered = config;
		},
		unregisterProvider: () => {},
		on: (event: string, handler: () => void) => {
			handlers.set(event, handler);
		},
		getThinkingLevel: () => "off",
	} as unknown as ExtensionAPI;

	const originalFetch = globalThis.fetch;
	globalThis.fetch = (async (
		url: string | URL | Request,
		init?: RequestInit,
	) => {
		assert.equal(
			init?.headers && (init.headers as Record<string, string>).Authorization,
			"Bearer omlx-key",
		);
		assert.equal(String(url), "https://omlx.home.g33k.top/v1/models/status");
		return jsonResponse({
			models: [
				{
					id: "real-model",
					max_context_window: 32768,
					max_tokens: 4096,
				},
			],
		});
	}) as typeof fetch;

	try {
		await extension(pi);
		await registered?.oauth?.login(
			callbacksReturning("https://omlx.home.g33k.top", "omlx-key"),
		);
		assert.equal(registered?.authHeader, true);
		assert.equal(registered?.apiKey, "$OMLX_API_KEY");
		assert.equal(registered?.models?.[0]?.id, "real-model");
	} finally {
		globalThis.fetch = originalFetch;
		handlers.get("session_shutdown")?.();
	}
});

test("multiple sessions share one polling loop and each registers the provider", async () => {
	const registrations = new Map<ExtensionAPI, ProviderConfig>();
	const handlersByPi = new Map<
		ExtensionAPI,
		Map<string, (...args: unknown[]) => unknown>
	>();
	const createPi = () => {
		const handlers = new Map<string, (...args: unknown[]) => unknown>();
		const pi = {
			registerProvider: (_provider: string, config: ProviderConfig) => {
				registrations.set(pi as ExtensionAPI, config);
			},
			unregisterProvider: () => {},
			on: (event: string, handler: (...args: unknown[]) => unknown) => {
				handlers.set(event, handler);
			},
			getThinkingLevel: () => "off",
		} as unknown as ExtensionAPI;
		handlersByPi.set(pi, handlers);
		return pi;
	};
	const pi1 = createPi();
	const pi2 = createPi();
	const pi3 = createPi();

	const originalBaseUrl = process.env.OMLX_BASE_URL;
	const originalApiKey = process.env.OMLX_API_KEY;
	const originalFetch = globalThis.fetch;
	let fetchCount = 0;
	process.env.OMLX_BASE_URL = "http://omlx.test";
	process.env.OMLX_API_KEY = "test-key";
	globalThis.fetch = (async () =>
		jsonResponse({
			models: [
				{
					id: "shared-model",
					max_context_window: 32768,
					max_tokens: 4096,
				},
			],
		})) as typeof fetch;
	const wrappedFetch = globalThis.fetch;
	globalThis.fetch = (async (...args: Parameters<typeof fetch>) => {
		fetchCount += 1;
		return wrappedFetch(...args);
	}) as typeof fetch;

	try {
		await extension(pi1);
		assert.equal(registrations.get(pi1)?.models?.[0]?.id, "shared-model");
		assert.equal(fetchCount, 1);
		assert.ok(handlersByPi.get(pi1)?.has("before_provider_request"));

		await extension(pi2);
		assert.equal(registrations.get(pi2)?.models?.[0]?.id, "shared-model");
		assert.ok(handlersByPi.get(pi2)?.has("before_provider_request"));
		assert.equal(fetchCount, 1);

		handlersByPi.get(pi1)?.get("session_shutdown")?.();
		assert.equal(fetchCount, 1);
		handlersByPi.get(pi2)?.get("session_shutdown")?.();
		handlersByPi.get(pi3)?.get("session_shutdown")?.();

		await extension(pi3);
		assert.equal(registrations.get(pi3)?.models?.[0]?.id, "shared-model");
		assert.equal(fetchCount, 2);
	} finally {
		for (const pi of [pi1, pi2, pi3]) {
			handlersByPi.get(pi)?.get("session_shutdown")?.();
		}
		globalThis.fetch = originalFetch;
		if (originalBaseUrl === undefined) delete process.env.OMLX_BASE_URL;
		else process.env.OMLX_BASE_URL = originalBaseUrl;
		if (originalApiKey === undefined) delete process.env.OMLX_API_KEY;
		else process.env.OMLX_API_KEY = originalApiKey;
	}
});
