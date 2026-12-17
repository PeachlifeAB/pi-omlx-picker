import { strict as assert } from "node:assert";
import { test } from "vitest";
import { applyOmlxThinkingControls } from "../src/thinking.ts";

test("applyOmlxThinkingControls disables thinking explicitly", () => {
	const payload = applyOmlxThinkingControls(
		{
			model: "Qwen3.6-35B-A3B-4bit-DWQ",
			thinking_budget: 32768,
			chat_template_kwargs: { tools: ["x"] },
		},
		"off",
		true,
	) as Record<string, unknown>;

	assert.equal(payload.thinking_budget, 0);
	assert.deepEqual(payload.chat_template_kwargs, {
		tools: ["x"],
		enable_thinking: false,
	});
});

test("applyOmlxThinkingControls preserves Pi-computed thinking budget for capable models", () => {
	const payload = applyOmlxThinkingControls(
		{
			model: "Qwen3.6-35B-A3B-4bit-DWQ",
			thinking_budget: 10240,
			chat_template_kwargs: { enable_thinking: true },
		},
		"medium",
		true,
	) as Record<string, unknown>;

	assert.equal(payload.thinking_budget, 10240);
	assert.deepEqual(payload.chat_template_kwargs, { enable_thinking: true });
});

test("applyOmlxThinkingControls does not manually enable thinking for capable models", () => {
	const payload = applyOmlxThinkingControls(
		{ model: "Qwen3.6-35B-A3B-4bit-DWQ" },
		"medium",
		true,
	) as Record<string, unknown>;

	assert.equal("thinking_budget" in payload, false);
	assert.equal("chat_template_kwargs" in payload, false);
});

test("applyOmlxThinkingControls does not invent an xhigh OMLX budget", () => {
	const payload = applyOmlxThinkingControls(
		{ model: "Qwen3.6-35B-A3B-4bit-DWQ" },
		"xhigh",
		true,
	) as Record<string, unknown>;

	assert.equal("thinking_budget" in payload, false);
	assert.equal("chat_template_kwargs" in payload, false);
});

test("applyOmlxThinkingControls disables thinking when model metadata is false", () => {
	const payload = applyOmlxThinkingControls(
		{ model: "non-thinking", thinking_budget: 32768 },
		"high",
		false,
	) as Record<string, unknown>;

	assert.equal(payload.thinking_budget, 0);
	assert.deepEqual(payload.chat_template_kwargs, { enable_thinking: false });
});

test("applyOmlxThinkingControls disables thinking when model metadata is missing or null", () => {
	for (const metadata of [undefined, null]) {
		const payload = applyOmlxThinkingControls(
			{ model: "unknown" },
			"medium",
			metadata,
		) as Record<string, unknown>;
		assert.equal(payload.thinking_budget, 0);
		assert.deepEqual(payload.chat_template_kwargs, { enable_thinking: false });
	}
});

test("applyOmlxThinkingControls forwards reasoning_effort for models with discrete reasoning_levels", () => {
	const levels = ["off", "low", "high", "xhigh"];

	for (const effort of ["low", "high", "xhigh"]) {
		const payload = applyOmlxThinkingControls(
			{ model: "Qwen4-35B-A3B-oQ3h-mtp" },
			effort,
			null,
			levels,
		) as Record<string, unknown>;
		assert.equal(payload.reasoning_effort, effort);
		assert.equal("thinking_budget" in payload, false);
		assert.equal("chat_template_kwargs" in payload, false);
	}
});

test("applyOmlxThinkingControls disables discrete-effort models with reasoning_effort off without mixing enable_thinking", () => {
	const payload = applyOmlxThinkingControls(
		{
			model: "Qwen4-35B-A3B-oQ3h-mtp",
			chat_template_kwargs: { enable_thinking: true, tools: ["x"] },
		},
		"off",
		null,
		["off", "low", "high", "xhigh"],
	) as Record<string, unknown>;

	assert.equal(payload.reasoning_effort, "off");
	assert.equal(payload.thinking_budget, 0);
	assert.deepEqual(payload.chat_template_kwargs, { tools: ["x"] });
});

test("applyOmlxThinkingControls drops empty chat_template_kwargs when stripping enable_thinking", () => {
	const payload = applyOmlxThinkingControls(
		{
			model: "Qwen4-35B-A3B-oQ3h-mtp",
			chat_template_kwargs: { enable_thinking: true },
		},
		"off",
		true,
		["off", "low", "high", "xhigh"],
	) as Record<string, unknown>;

	assert.equal(payload.reasoning_effort, "off");
	assert.equal(payload.thinking_budget, 0);
	assert.equal("chat_template_kwargs" in payload, false);
});

test("applyOmlxThinkingControls does not disable forced-thinking models lacking an off level", () => {
	const input = { model: "K2-Horizon", reasoning_effort: "low" };
	const payload = applyOmlxThinkingControls(input, "off", null, [
		"low",
		"medium",
		"high",
	]);

	assert.equal(payload, input);
});

test("applyOmlxThinkingControls respects explicit thinkingDefault false even when reasoning_levels are present", () => {
	const payload = applyOmlxThinkingControls(
		{ model: "Qwen4-35B-A3B-oQ3h-mtp" },
		"high",
		false,
		["off", "low", "high", "xhigh"],
	) as Record<string, unknown>;

	assert.equal(payload.thinking_budget, 0);
	assert.deepEqual(payload.chat_template_kwargs, { enable_thinking: false });
	assert.equal("reasoning_effort" in payload, false);
});

test("applyOmlxThinkingControls treats binary on/off reasoning_levels with null thinkingDefault as capable", () => {
	const enabledPayload = applyOmlxThinkingControls(
		{ model: "deepseek-v4" },
		"high",
		null,
		["off", "on"],
	) as Record<string, unknown>;
	assert.equal("thinking_budget" in enabledPayload, false);
	assert.equal("chat_template_kwargs" in enabledPayload, false);

	const offPayload = applyOmlxThinkingControls(
		{ model: "deepseek-v4" },
		"off",
		null,
		["off", "on"],
	) as Record<string, unknown>;
	assert.equal(offPayload.thinking_budget, 0);
	assert.deepEqual(offPayload.chat_template_kwargs, { enable_thinking: false });
});
