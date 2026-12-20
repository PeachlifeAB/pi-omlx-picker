import { strict as assert } from "node:assert";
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

test("toProviderConfig treats OMLX reasoning_levels as reasoning capable with a matching level map", () => {
	const config = toProviderConfig("http://example.test/v1", "OMLX_API_KEY", [
		{
			id: "qwen-ladder",
			thinkingDefault: null,
			reasoningParser: "qwen",
			reasoningLevels: ["off", "low", "high", "xhigh"],
			contextWindow: 150000,
			maxTokens: 15000,
		},
		{
			id: "off-only",
			reasoningLevels: ["off"],
			contextWindow: 32768,
			maxTokens: 8192,
		},
		{
			id: "explicit-off",
			thinkingDefault: false,
			reasoningLevels: ["off", "low"],
			contextWindow: 32768,
			maxTokens: 8192,
		},
	]);

	const ladder = config.models?.[0];
	assert.equal(ladder?.reasoning, true);
	assert.deepEqual(ladder?.thinkingLevelMap, {
		off: "off",
		minimal: null,
		low: "low",
		medium: null,
		high: "high",
		xhigh: "xhigh",
		max: null,
	});
	assert.equal(
		(ladder?.compat as { thinkingFormat?: string } | undefined)?.thinkingFormat,
		"qwen-chat-template",
	);

	assert.equal(config.models?.[1]?.reasoning, false);
	assert.equal(config.models?.[1]?.thinkingLevelMap, undefined);
	assert.equal(config.models?.[2]?.reasoning, false);
	assert.equal(config.models?.[2]?.thinkingLevelMap, undefined);
});

test("toProviderConfig falls back to a local reasoning_effort overlay when OMLX reports no ladder", () => {
	const config = toProviderConfig("http://example.test/v1", "OMLX_API_KEY", [
		{
			id: "effort-overlay",
			chatTemplateKwargs: { reasoning_effort: "medium" },
			contextWindow: 32768,
			maxTokens: 8192,
		},
		{
			id: "summary-overlay",
			thinkingDefault: null,
			settingsSummary: { reasoningEffort: "high" },
			contextWindow: 32768,
			maxTokens: 8192,
		},
	]);

	const first = config.models?.[0];
	assert.equal(first?.reasoning, true);
	assert.deepEqual(first?.thinkingLevelMap, {
		off: "off",
		minimal: null,
		low: null,
		medium: "medium",
		high: null,
		xhigh: null,
		max: null,
	});

	const second = config.models?.[1];
	assert.equal(second?.reasoning, true);
	assert.equal(second?.thinkingLevelMap?.high, "high");
});
