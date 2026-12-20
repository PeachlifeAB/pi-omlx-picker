import type { OpenAICompletionsCompat } from "@earendil-works/pi-ai";

type ThinkingFormat = NonNullable<OpenAICompletionsCompat["thinkingFormat"]>;

type PiThinkingLevel =
	| "off"
	| "minimal"
	| "low"
	| "medium"
	| "high"
	| "xhigh"
	| "max";

const OMLX_CHAT_TEMPLATE_FORMAT: ThinkingFormat = "qwen-chat-template";
const NO_THINKING_FORMAT: ThinkingFormat = "openai";

const REASONING_PARSER_FORMATS: Record<string, ThinkingFormat> = {
	qwen: OMLX_CHAT_TEMPLATE_FORMAT,
	qwen_3_coder: OMLX_CHAT_TEMPLATE_FORMAT,
	llama: OMLX_CHAT_TEMPLATE_FORMAT,
	harmony: OMLX_CHAT_TEMPLATE_FORMAT,
	deepseek_v4: OMLX_CHAT_TEMPLATE_FORMAT,
};

/** Pi's `off` plus every non-off thinking level, in ascending effort order. */
const PI_THINKING_LEVELS: readonly PiThinkingLevel[] = [
	"off",
	"minimal",
	"low",
	"medium",
	"high",
	"xhigh",
	"max",
];

export function thinkingFormatFor(
	reasoningParser: string | undefined,
): ThinkingFormat {
	if (!reasoningParser) return NO_THINKING_FORMAT;
	return (
		REASONING_PARSER_FORMATS[reasoningParser.toLowerCase()] ??
		NO_THINKING_FORMAT
	);
}

/**
 * Normalize the thinking levels OMLX advertises (`reasoning_levels` in
 * `/models/status`, or `reasoning_efforts` / local `chat_template_kwargs`
 * `reasoning_effort`) to Pi's vocabulary.
 *
 * OMLX reports its own ladder (e.g. `["off", "low", "high", "xhigh"]`). Pi's
 * levels that OMLX does not advertise stay hidden, so Pi never offers a choice
 * the server cannot serve. `off` is always included. Returns `undefined` when
 * the model cannot think at all.
 */
export function normalizeReasoningLevels(
	levels: readonly string[] | undefined,
): PiThinkingLevel[] | undefined {
	if (!levels || levels.length === 0) return undefined;
	const advertised = new Set(
		levels
			.map((level) => level.trim().toLowerCase())
			.filter((level) => level.length > 0),
	);
	const supported = PI_THINKING_LEVELS.filter(
		(level) => level === "off" || advertised.has(level),
	);
	return supported.length > 1 ? [...supported] : undefined;
}

/** Whether OMLX's advertised levels mean the model can think at all. */
export function reasoningLevelsCapable(
	levels: readonly string[] | undefined,
): boolean {
	return normalizeReasoningLevels(levels) !== undefined;
}

/**
 * Build Pi's `thinkingLevelMap` for the levels a model actually supports.
 * `null` hides every level OMLX does not advertise; a string value is the
 * effort sent to the provider.
 */
export function thinkingLevelMapFor(
	levels: readonly string[] | undefined,
): Partial<Record<PiThinkingLevel, string | null>> | undefined {
	const normalized = normalizeReasoningLevels(levels);
	if (!normalized) return undefined;
	const map: Partial<Record<PiThinkingLevel, string | null>> = {};
	for (const level of PI_THINKING_LEVELS) {
		map[level] = normalized.includes(level) ? level : null;
	}
	return map;
}
