import type { ThinkingLevelMap } from "@earendil-works/pi-ai";

const PI_THINKING_LEVELS = [
	"off",
	"minimal",
	"low",
	"medium",
	"high",
	"xhigh",
	"max",
] as const;

const PI_EFFORT_LEVELS = new Set<string>(
	PI_THINKING_LEVELS.filter((level) => level !== "off"),
);

export function discreteEffortLevels(
	reasoningLevels?: readonly string[],
): string[] {
	if (!reasoningLevels?.length) return [];
	return reasoningLevels.filter((level) => PI_EFFORT_LEVELS.has(level));
}

export function isReasoningCapable(
	modelThinkingDefault?: boolean | null,
	reasoningLevels?: readonly string[],
): boolean {
	if (modelThinkingDefault === false) return false;
	if (modelThinkingDefault === true) return true;
	if (!reasoningLevels?.length) return false;
	return (
		reasoningLevels.includes("on") ||
		discreteEffortLevels(reasoningLevels).length > 0
	);
}

export function buildThinkingLevelMap(
	reasoningLevels?: readonly string[],
): ThinkingLevelMap | undefined {
	if (discreteEffortLevels(reasoningLevels).length === 0) return undefined;
	const supported = new Set(reasoningLevels);
	const map: ThinkingLevelMap = {};
	for (const level of PI_THINKING_LEVELS) {
		map[level] = supported.has(level) ? level : null;
	}
	return map;
}

export function applyOmlxThinkingControls(
	payload: unknown,
	level: string,
	modelThinkingDefault?: boolean | null,
	modelReasoningLevels?: readonly string[],
): unknown {
	if (!payload || typeof payload !== "object" || Array.isArray(payload))
		return payload;

	const current = payload as Record<string, unknown>;
	const chatTemplateKwargs = current.chat_template_kwargs;
	const existingChatTemplateKwargs =
		chatTemplateKwargs &&
		typeof chatTemplateKwargs === "object" &&
		!Array.isArray(chatTemplateKwargs)
			? (chatTemplateKwargs as Record<string, unknown>)
			: {};

	if (
		modelThinkingDefault !== false &&
		discreteEffortLevels(modelReasoningLevels).length > 0
	) {
		const supported = new Set(modelReasoningLevels);
		const normalizedLevel = level.trim().toLowerCase();
		if (normalizedLevel === "off") {
			if (!supported.has("off")) return current;
			const next: Record<string, unknown> = {
				...current,
				thinking_budget: 0,
				reasoning_effort: "off",
			};
			if ("enable_thinking" in existingChatTemplateKwargs) {
				const { enable_thinking: _dropped, ...rest } =
					existingChatTemplateKwargs;
				if (Object.keys(rest).length > 0) {
					next.chat_template_kwargs = rest;
				} else {
					delete next.chat_template_kwargs;
				}
			}
			return next;
		}
		if (supported.has(normalizedLevel)) {
			if (current.reasoning_effort === normalizedLevel) return current;
			return { ...current, reasoning_effort: normalizedLevel };
		}
		return current;
	}

	const enabled =
		isReasoningCapable(modelThinkingDefault, modelReasoningLevels) &&
		level !== "off";

	if (enabled) return current;

	return {
		...current,
		thinking_budget: 0,
		chat_template_kwargs: {
			...existingChatTemplateKwargs,
			enable_thinking: false,
		},
	};
}
