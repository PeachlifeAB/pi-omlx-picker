import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { PROVIDER_KEY } from "./src/auth-storage.ts";
import { loadDotenvFromExtensionDir } from "./src/dotenv.ts";
import {
	createLoginOmlx,
	getOmlxApiKey,
	refreshOmlxToken,
} from "./src/oauth-login.ts";

loadDotenvFromExtensionDir(import.meta.url);

import {
	fetchModels,
	type OmlxModel,
	readCatalogCache,
	resolveLocalModelSettingsPath,
	writeCatalogCache,
} from "./src/catalog.ts";
import {
	DEFAULT_OMLX_BASE_URL,
	hasOmlxTarget,
	loadConfig,
	type OmlxConfig,
	resolveConfiguredApiKey,
} from "./src/config.ts";
import { pickerDebug } from "./src/debug.ts";
import { toProviderConfig } from "./src/provider.ts";
import { applyOmlxThinkingControls } from "./src/thinking.ts";

const PROVIDER = PROVIDER_KEY;
const SHARED_STATE_KEY = Symbol.for("pi-omlx-picker/shared-state");

const STARTUP_TIMEOUT_MS = 2_000;
const POLL_INTERVAL_MS = 10 * 60 * 1000;
const BACKOFF_BASE_MS = 2_000;
const BACKOFF_MAX_MS = 60_000;

interface SharedState {
	config: OmlxConfig | undefined;
	catalog: OmlxModel[];
	registered: boolean;
	lastError: string | undefined;
	lastRefreshAt: string | undefined;
	modelSettingsPath: string | undefined;
	keyless: boolean;
	participants: Set<ExtensionAPI>;
	pollAbort: AbortController | undefined;
	initialRefresh: Promise<RefreshResult> | undefined;
	pollStartDelayMs: number | undefined;
}

function getSharedState(): SharedState {
	const globalState = globalThis as Record<PropertyKey, unknown>;
	const existing = globalState[SHARED_STATE_KEY] as SharedState | undefined;
	if (existing !== undefined) return existing;
	const created: SharedState = {
		config: undefined,
		catalog: [],
		registered: false,
		lastError: undefined,
		lastRefreshAt: undefined,
		modelSettingsPath: undefined,
		keyless: false,
		participants: new Set(),
		pollAbort: undefined,
		initialRefresh: undefined,
		pollStartDelayMs: undefined,
	};
	globalState[SHARED_STATE_KEY] = created;
	return created;
}

export default async function (pi: ExtensionAPI): Promise<void> {
	const shared = getSharedState();
	shared.participants.add(pi);

	pi.on("model_select", (event) => {
		pickerDebug("model_select", {
			provider: event.model.provider,
			model: event.model.id,
			source: event.source,
		});
	});

	pi.on("before_provider_request", (event, ctx) => {
		if (ctx.model?.provider !== PROVIDER) return;
		pickerDebug("before_provider_request", {
			provider: ctx.model.provider,
			model: ctx.model.id,
			payloadKeys:
				event.payload && typeof event.payload === "object"
					? Object.keys(event.payload as object)
					: [],
		});
		const activeModel = findCatalogModel(shared.catalog, ctx.model.id);
		return applyOmlxThinkingControls(
			event.payload,
			pi.getThinkingLevel(),
			activeModel?.thinkingDefault,
		);
	});

	pi.on("session_shutdown", () => {
		shared.participants.delete(pi);
		if (shared.participants.size === 0) stopPolling(shared);
	});

	registerCachedOrSetupModels(pi, shared);
	const initialRefresh = startInitialRefresh(shared);
	if (initialRefresh === undefined) {
		ensurePolling(shared);
		return;
	}
	const initialResult = await initialRefresh;
	if (!shared.participants.has(pi)) return;
	if (initialResult !== "registered") refreshRegistrationFallback(shared);
	if (shared.participants.size === 0) return;
	ensurePolling(
		shared,
		initialResult === "registered" ? POLL_INTERVAL_MS : BACKOFF_BASE_MS,
	);
}

function startInitialRefresh(
	shared: SharedState,
): Promise<RefreshResult> | undefined {
	if (shared.pollAbort !== undefined) return undefined;
	if (shared.initialRefresh === undefined) {
		const refresh = refreshProvider(shared, {
			timeoutMs: STARTUP_TIMEOUT_MS,
		}).finally(() => {
			if (shared.initialRefresh === refresh) shared.initialRefresh = undefined;
		});
		shared.initialRefresh = refresh;
	}
	return shared.initialRefresh;
}

function ensurePolling(shared: SharedState, initialDelayMs?: number): void {
	if (shared.pollAbort !== undefined || shared.participants.size === 0) return;
	if (initialDelayMs !== undefined) shared.pollStartDelayMs = initialDelayMs;
	const controller = new AbortController();
	shared.pollAbort = controller;
	void pollLoop(shared, controller.signal)
		.catch((err) => {
			shared.lastError = err instanceof Error ? err.message : String(err);
		})
		.finally(() => {
			if (shared.pollAbort === controller) shared.pollAbort = undefined;
		});
}

function stopPolling(shared: SharedState): void {
	const controller = shared.pollAbort;
	if (controller === undefined) return;
	shared.pollAbort = undefined;
	shared.pollStartDelayMs = undefined;
	controller.abort();
}

async function pollLoop(
	shared: SharedState,
	signal: AbortSignal,
): Promise<void> {
	let backoffMs = BACKOFF_BASE_MS;
	let nextDelayMs = shared.pollStartDelayMs ?? 0;
	shared.pollStartDelayMs = undefined;
	while (!signal.aborted && shared.participants.size > 0) {
		if (nextDelayMs > 0) await sleep(nextDelayMs, signal);
		if (signal.aborted || shared.participants.size === 0) return;
		const result = await refreshProvider(shared, {
			timeoutMs: STARTUP_TIMEOUT_MS,
			signal,
		});
		if (signal.aborted) return;
		if (result === "registered") {
			backoffMs = BACKOFF_BASE_MS;
			nextDelayMs = POLL_INTERVAL_MS;
		} else {
			refreshRegistrationFallback(shared);
			nextDelayMs = backoffMs;
			backoffMs = Math.min(backoffMs * 2, BACKOFF_MAX_MS);
		}
	}
}

function tryLoadConfig(): OmlxConfig | undefined {
	try {
		return loadConfig();
	} catch {
		return undefined;
	}
}

type DiskRegistration =
	| { kind: "models"; config: OmlxConfig; models: OmlxModel[] }
	| { kind: "setup"; config: OmlxConfig; message: string };

function readDiskRegistration(): DiskRegistration {
	const config = tryLoadConfig() ?? {
		apiRoot: DEFAULT_OMLX_BASE_URL,
		apiKeyEnvVar: "OMLX_API_KEY",
	};
	const configured = resolveConfiguredApiKey() || hasOmlxTarget();
	const models = configured
		? registrableCachedModels(readCatalogCache(config.apiRoot))
		: undefined;
	if (models === undefined) {
		return {
			kind: "setup",
			config,
			message: configured
				? "No cached OMLX models with real max_context_window/max_tokens; waiting for live catalog refresh."
				: "OMLX credentials are not set. Run /login and choose OMLX.",
		};
	}
	return { kind: "models", config, models };
}

// Attached to every registerProvider call so "Use a subscription" in pi's
// native /login always offers OMLX with a base-URL prompt (e.g. a Tailscale
// host) followed by an API key prompt. "Use an API key" only asks for a key.
// The oauth login itself fetches and registers the real catalog before
// returning, so pi's post-login modelRegistry.refresh() sees real models
// immediately.
function buildOmlxOauth(shared: SharedState) {
	return {
		name: "OMLX",
		login: createLoginOmlx(async (baseUrl, apiKey) => {
			const result = await fetchAndRegister(
				shared,
				{ apiRoot: baseUrl, apiKeyEnvVar: "OMLX_API_KEY" },
				apiKey,
			);
			return result === "registered"
				? { ok: true as const }
				: { ok: false as const, error: shared.lastError ?? "unknown error" };
		}),
		refreshToken: refreshOmlxToken,
		getApiKey: getOmlxApiKey,
	};
}

function applyModelsState(
	shared: SharedState,
	config: OmlxConfig,
	models: OmlxModel[],
	modelSettingsPath: string | undefined,
	explicitApiKey: string | undefined,
): void {
	shared.config = config;
	shared.catalog = models;
	shared.registered = true;
	shared.lastError = undefined;
	shared.lastRefreshAt = new Date().toISOString();
	shared.modelSettingsPath = modelSettingsPath;
	shared.keyless = !explicitApiKey && !resolveConfiguredApiKey();
}

function applyLoginOnlyState(
	shared: SharedState,
	config: OmlxConfig,
	message: string,
): void {
	shared.config = config;
	shared.catalog = [];
	shared.registered = false;
	shared.lastError = message;
	shared.lastRefreshAt = new Date().toISOString();
	shared.modelSettingsPath = undefined;
}

function registerModelsOn(pi: ExtensionAPI, shared: SharedState): void {
	if (shared.config === undefined) return;
	pi.registerProvider(PROVIDER, {
		name: "OMLX",
		oauth: buildOmlxOauth(shared),
		...toProviderConfig(
			shared.config.apiRoot,
			shared.config.apiKeyEnvVar,
			shared.catalog,
			undefined,
			{
				keyless: shared.keyless,
			},
		),
	});
	pickerDebug("provider_registered", {
		provider: PROVIDER,
		models: shared.catalog.length,
		streamSimple: true,
	});
}

function registerLoginOnlyOn(pi: ExtensionAPI, shared: SharedState): void {
	pi.unregisterProvider(PROVIDER);
	pi.registerProvider(PROVIDER, {
		name: "OMLX",
		oauth: buildOmlxOauth(shared),
	});
}

function registerAllParticipants(shared: SharedState): void {
	for (const participant of shared.participants) {
		try {
			registerModelsOn(participant, shared);
		} catch (err) {
			shared.lastError = err instanceof Error ? err.message : String(err);
		}
	}
}

function registerLoginOnlyForAllParticipants(shared: SharedState): void {
	for (const participant of shared.participants) {
		try {
			registerLoginOnlyOn(participant, shared);
		} catch (err) {
			shared.lastError = err instanceof Error ? err.message : String(err);
		}
	}
}

function isRegistrableModel(model: OmlxModel): boolean {
	return (
		typeof model.contextWindow === "number" &&
		model.contextWindow > 0 &&
		typeof model.maxTokens === "number" &&
		model.maxTokens > 0
	);
}

function registrableCachedModels(
	models: OmlxModel[] | undefined,
): OmlxModel[] | undefined {
	const registrable = models?.filter(isRegistrableModel) ?? [];
	return registrable.length > 0 ? registrable : undefined;
}

function missingLimitModelIds(models: OmlxModel[]): string[] {
	return models.filter((model) => !isRegistrableModel(model)).map((m) => m.id);
}

function registerCachedOrSetupModels(
	pi: ExtensionAPI,
	shared: SharedState,
): void {
	const registration = readDiskRegistration();
	if (registration.kind === "models") {
		const modelSettingsPath =
			shared.config?.apiRoot === registration.config.apiRoot
				? shared.modelSettingsPath
				: undefined;
		applyModelsState(
			shared,
			registration.config,
			registration.models,
			modelSettingsPath,
			undefined,
		);
		registerModelsOn(pi, shared);
		return;
	}
	if (
		shared.registered &&
		shared.catalog.length > 0 &&
		shared.config?.apiRoot === registration.config.apiRoot
	) {
		registerModelsOn(pi, shared);
		return;
	}
	applyLoginOnlyState(shared, registration.config, registration.message);
	registerLoginOnlyOn(pi, shared);
}

function refreshRegistrationFallback(shared: SharedState): void {
	const registration = readDiskRegistration();
	if (registration.kind === "models") {
		if (
			shared.registered &&
			shared.catalog.length > 0 &&
			shared.config?.apiRoot === registration.config.apiRoot
		) {
			return;
		}
		const modelSettingsPath =
			shared.config?.apiRoot === registration.config.apiRoot
				? shared.modelSettingsPath
				: undefined;
		applyModelsState(
			shared,
			registration.config,
			registration.models,
			modelSettingsPath,
			undefined,
		);
		registerAllParticipants(shared);
		return;
	}
	if (
		shared.registered &&
		shared.catalog.length > 0 &&
		shared.config?.apiRoot === registration.config.apiRoot
	) {
		return;
	}
	const alreadyLoginOnly =
		!shared.registered &&
		shared.catalog.length === 0 &&
		shared.config?.apiRoot === registration.config.apiRoot &&
		shared.config?.apiKeyEnvVar === registration.config.apiKeyEnvVar;
	applyLoginOnlyState(shared, registration.config, registration.message);
	if (!alreadyLoginOnly) registerLoginOnlyForAllParticipants(shared);
}

type RefreshResult = "registered" | "not_configured" | "failed";

async function refreshProvider(
	shared: SharedState,
	opts: { timeoutMs?: number; signal?: AbortSignal } = {},
): Promise<RefreshResult> {
	const config = loadConfig();
	const apiKey = resolveConfiguredApiKey();
	if (!apiKey && !hasOmlxTarget()) {
		shared.lastError = "OMLX credentials are not set";
		return "not_configured";
	}
	return fetchAndRegister(shared, config, apiKey ?? "", opts);
}

/**
 * Fetches the live catalog for an explicit apiRoot/apiKey and registers it.
 * Used by the poll loop (values re-derived from storage/env) and by the
 * oauth login flow (values just entered in the dialog, before pi persists
 * them) — the login flow can't wait for the poll's next tick, since pi
 * calls modelRegistry.refresh() synchronously right after login() resolves.
 */
async function fetchAndRegister(
	shared: SharedState,
	config: OmlxConfig,
	apiKey: string,
	opts: { timeoutMs?: number; signal?: AbortSignal } = {},
): Promise<RefreshResult> {
	const modelSettingsPath = resolveLocalModelSettingsPath(
		process.env.OMLX_MODEL_SETTINGS_PATH,
	);

	let models: OmlxModel[];
	try {
		models = await fetchModels(config.apiRoot, apiKey, {
			modelSettingsPath,
			timeoutMs: opts.timeoutMs,
			...(opts.signal === undefined ? {} : { signal: opts.signal }),
		});
	} catch (err) {
		if (opts.signal?.aborted) return "failed";
		shared.lastError = err instanceof Error ? err.message : String(err);
		return "failed";
	}
	if (opts.signal?.aborted) return "failed";

	const missingLimitIds = missingLimitModelIds(models);
	const registrable = models.filter(isRegistrableModel);

	if (registrable.length === 0) {
		shared.lastError =
			missingLimitIds.length > 0
				? `No OMLX models have max_context_window and max_tokens (${missingLimitIds.length} models missing limits)`
				: "OMLX returned 0 models";
		return "failed";
	}

	writeCatalogCache(config.apiRoot, registrable);
	applyModelsState(shared, config, registrable, modelSettingsPath, apiKey);
	registerAllParticipants(shared);
	return "registered";
}

function findCatalogModel(
	catalog: OmlxModel[],
	id: string | undefined,
): OmlxModel | undefined {
	return id ? catalog.find((model) => model.id === id) : undefined;
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
	if (signal.aborted) return Promise.resolve();
	return new Promise((resolve) => {
		let timer: ReturnType<typeof setTimeout> | undefined;
		const onAbort = () => {
			if (timer !== undefined) clearTimeout(timer);
			signal.removeEventListener("abort", onAbort);
			resolve();
		};
		timer = setTimeout(() => {
			signal.removeEventListener("abort", onAbort);
			resolve();
		}, ms);
		timer.unref?.();
		signal.addEventListener("abort", onAbort, { once: true });
	});
}
