import type {
	ProviderConfig,
	ProviderModelConfig,
} from "@earendil-works/pi-coding-agent";
import type { OmlxModel } from "./catalog.ts";
import { FREE_COST } from "./pricing.ts";
import {
	resolveFirstDeltaTimeoutMs,
	type StreamTimeoutEvent,
	streamOmlxOpenAICompletions,
} from "./stream.ts";
import {
	normalizeReasoningLevels,
	thinkingFormatFor,
	thinkingLevelMapFor,
} from "./thinking-format.ts";

const BASE_COMPAT = {
	supportsDeveloperRole: false,
	supportsReasoningEffort: false,
	supportsLongCacheRetention: true,
	maxTokensField: "max_tokens",
} as const;

export function toProviderConfig(
	apiRoot: string,
	apiKeyEnvVar: string,
	models: OmlxModel[],
	onStreamTimeout?: (event: StreamTimeoutEvent) => void,
	options: { keyless?: boolean } = {},
): ProviderConfig {
	const config: ProviderConfig = {
		baseUrl: apiRoot,
		api: "openai-completions",
		// Keyless server (skip_api_key_verification): no auth header. Pi rejects
		// authHeader:true with no key, and resolveConfigValueOrThrow would throw
		// on an unset $OMLX_API_KEY — so both apiKey and authHeader stay off.
		authHeader: !options.keyless,
		streamSimple: (model, context, streamOptions) =>
			streamOmlxOpenAICompletions(
				model,
				context,
				streamOptions,
				resolveFirstDeltaTimeoutMs(),
				onStreamTimeout,
			),
		models: models.map(toProviderModel),
	};
	if (!options.keyless) config.apiKey = `$${apiKeyEnvVar}`;
	return config;
}

function requirePositive(
	value: number | undefined,
	modelId: string,
	field: string,
): number {
	if (typeof value === "number" && value > 0) return value;
	throw new Error(
		`OMLX model "${modelId}" did not report ${field}; cannot register it without a real value.`,
	);
}

export function isReasoningModel(m: OmlxModel): boolean {
	// Explicit metadata wins: a model the user (or OMLX) turned thinking off for
	// stays off even when the server advertises a reasoning ladder.
	if (typeof m.thinkingDefault === "boolean") return m.thinkingDefault;
	return reasoningLevelsFor(m) !== undefined;
}

/**
 * OMLX's advertised thinking ladder, falling back to a local settings overlay
 * that names either explicit levels or a single `reasoning_effort` value.
 */
function reasoningLevelsFor(m: OmlxModel): string[] | undefined {
	if (normalizeReasoningLevels(m.reasoningLevels)) return m.reasoningLevels;
	// Local settings overlays name a single effort, either flat
	// (`chat_template_kwargs.reasoning_effort`) or under `thinking` in the
	// catalog's settings summary.
	const effort =
		m.chatTemplateKwargs?.reasoning_effort ??
		m.settingsSummary?.reasoningEffort;
	return typeof effort === "string" && effort.trim() ? [effort] : undefined;
}

function toProviderModel(m: OmlxModel): ProviderModelConfig {
	const reasoning = isReasoningModel(m);
	const thinkingLevelMap = reasoning
		? thinkingLevelMapFor(reasoningLevelsFor(m))
		: undefined;
	return {
		id: m.id,
		name: m.displayName ?? m.id,
		reasoning,
		input: m.modelType === "vlm" ? ["text", "image"] : ["text"],
		cost: { ...FREE_COST },
		contextWindow: requirePositive(m.contextWindow, m.id, "max_context_window"),
		maxTokens: requirePositive(m.maxTokens, m.id, "max_tokens"),
		...(thinkingLevelMap ? { thinkingLevelMap } : {}),
		compat: reasoning
			? { ...BASE_COMPAT, thinkingFormat: thinkingFormatFor(m.reasoningParser) }
			: { ...BASE_COMPAT },
	};
}
