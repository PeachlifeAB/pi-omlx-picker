import { strict as assert } from "node:assert";
import { getSupportedThinkingLevels, type Model } from "@earendil-works/pi-ai";
import { test } from "vitest";
import { toProviderConfig } from "../src/provider.ts";

test("toProviderConfig marks apiKey env var references explicitly", () => {
	const config = toProviderConfig("http://example.test/v1", "OMLX_API_KEY", []);

	assert.equal(config.apiKey, "$OMLX_API_KEY");
	assert.equal(config.authHeader, true);
});

test("toProviderConfig omits apiKey and auth header for keyless servers", () => {
	const config = toProviderConfig(
		"http://example.test/v1",
		"OMLX_API_KEY",
		[],
		undefined,
		{ keyless: true },
	);

	assert.equal(config.apiKey, undefined);
	assert.equal(config.authHeader, false);
});

test("toProviderConfig marks only explicit thinking_default true as reasoning capable", () => {
	const config = toProviderConfig("http://example.test/v1", "OMLX_API_KEY", [
		{
			id: "qwen",
			thinkingDefault: true,
			reasoningParser: "qwen",
			contextWindow: 32768,
			maxTokens: 8192,
		},
		{
			id: "gemma",
			thinkingDefault: false,
			contextWindow: 32768,
			maxTokens: 8192,
		},
		{ id: "plain", contextWindow: 32768, maxTokens: 8192 },
		{
			id: "no-toggle",
			thinkingDefault: null,
			contextWindow: 32768,
			maxTokens: 8192,
		},
	]);

	assert.equal(config.models?.[0]?.reasoning, true);
	assert.equal(config.models?.[1]?.reasoning, false);
	assert.equal(config.models?.[2]?.reasoning, false);
	assert.equal(config.models?.[3]?.reasoning, false);
	assert.deepEqual(config.models?.[0]?.compat, {
		supportsDeveloperRole: false,
		supportsReasoningEffort: false,
		supportsLongCacheRetention: true,
		maxTokensField: "max_tokens",
		thinkingFormat: "qwen-chat-template",
	});
	assert.deepEqual(config.models?.[1]?.compat, {
		supportsDeveloperRole: false,
		supportsReasoningEffort: false,
		supportsLongCacheRetention: true,
		maxTokensField: "max_tokens",
	});
	assert.deepEqual(config.models?.[2]?.compat, {
		supportsDeveloperRole: false,
		supportsReasoningEffort: false,
		supportsLongCacheRetention: true,
		maxTokensField: "max_tokens",
	});
	assert.deepEqual(config.models?.[3]?.compat, {
		supportsDeveloperRole: false,
		supportsReasoningEffort: false,
		supportsLongCacheRetention: true,
		maxTokensField: "max_tokens",
	});
});

test("toProviderConfig maps displayName to Pi name and keeps OMLX-only settings out of provider model", () => {
	const config = toProviderConfig("http://example.test/v1", "OMLX_API_KEY", [
		{
			id: "raw-model-id",
			displayName: "Human Model Name",
			description: "Shown in /omlx-status only",
			contextWindow: 32768,
			maxTokens: 8192,
			taskBudgetTokens: 64000,
			maxToolResultTokens: 4096,
			settingsSummary: { sampling: { temperature: 0.2 } },
		},
	]);

	const model = config.models?.[0] as unknown as Record<string, unknown>;
	assert.equal(model.name, "Human Model Name");
	assert.equal(model.id, "raw-model-id");
	assert.equal("description" in model, false);
	assert.equal("taskBudgetTokens" in model, false);
	assert.equal("maxToolResultTokens" in model, false);
	assert.equal("settingsSummary" in model, false);
});

test("toProviderConfig maps discrete reasoning_levels to thinkingLevelMap and enables reasoning_effort", () => {
	const config = toProviderConfig("http://example.test/v1", "OMLX_API_KEY", [
		{
			id: "Qwen4-35B-A3B-oQ3h-mtp",
			thinkingDefault: null,
			reasoningParser: "qwen",
			reasoningLevels: ["off", "low", "high", "xhigh"],
			contextWindow: 1048576,
			maxTokens: 32768,
		},
		{
			id: "K2-Horizon",
			thinkingDefault: null,
			reasoningLevels: ["low", "medium", "high"],
			contextWindow: 131072,
			maxTokens: 32768,
		},
		{
			id: "Qwen3.6-35B-A3B",
			thinkingDefault: true,
			reasoningParser: "qwen",
			reasoningLevels: ["off", "on"],
			contextWindow: 262144,
			maxTokens: 32768,
		},
		{
			id: "deepseek-toggle-only",
			thinkingDefault: null,
			reasoningLevels: ["off", "on"],
			contextWindow: 131072,
			maxTokens: 32768,
		},
		{
			id: "explicitly-disabled",
			thinkingDefault: false,
			reasoningLevels: ["off", "low", "high", "xhigh"],
			contextWindow: 131072,
			maxTokens: 32768,
		},
		{
			id: "non-reasoning",
			thinkingDefault: null,
			reasoningLevels: [],
			contextWindow: 32768,
			maxTokens: 8192,
		},
	]);

	const [qwen4, k2, qwen36, deepseek, disabled, nonReasoning] =
		config.models ?? [];

	assert.equal(qwen4?.reasoning, true);
	assert.deepEqual(qwen4?.thinkingLevelMap, {
		off: "off",
		minimal: null,
		low: "low",
		medium: null,
		high: "high",
		xhigh: "xhigh",
		max: null,
	});
	assert.deepEqual(qwen4?.compat, {
		supportsDeveloperRole: false,
		supportsReasoningEffort: true,
		supportsLongCacheRetention: true,
		maxTokensField: "max_tokens",
		thinkingFormat: "openai",
	});
	assert.deepEqual(
		getSupportedThinkingLevels(qwen4 as unknown as Model<"openai-completions">),
		["off", "low", "high", "xhigh"],
	);

	assert.equal(k2?.reasoning, true);
	assert.deepEqual(k2?.thinkingLevelMap, {
		off: null,
		minimal: null,
		low: "low",
		medium: "medium",
		high: "high",
		xhigh: null,
		max: null,
	});
	assert.deepEqual(
		getSupportedThinkingLevels(k2 as unknown as Model<"openai-completions">),
		["low", "medium", "high"],
	);

	assert.equal(qwen36?.reasoning, true);
	assert.equal(qwen36?.thinkingLevelMap, undefined);
	assert.deepEqual(qwen36?.compat, {
		supportsDeveloperRole: false,
		supportsReasoningEffort: false,
		supportsLongCacheRetention: true,
		maxTokensField: "max_tokens",
		thinkingFormat: "qwen-chat-template",
	});

	assert.equal(deepseek?.reasoning, true);
	assert.equal(deepseek?.thinkingLevelMap, undefined);
	assert.deepEqual(deepseek?.compat, {
		supportsDeveloperRole: false,
		supportsReasoningEffort: false,
		supportsLongCacheRetention: true,
		maxTokensField: "max_tokens",
		thinkingFormat: "openai",
	});

	assert.equal(disabled?.reasoning, false);
	assert.equal(disabled?.thinkingLevelMap, undefined);
	assert.deepEqual(disabled?.compat, {
		supportsDeveloperRole: false,
		supportsReasoningEffort: false,
		supportsLongCacheRetention: true,
		maxTokensField: "max_tokens",
	});

	assert.equal(nonReasoning?.reasoning, false);
	assert.equal(nonReasoning?.thinkingLevelMap, undefined);
});
