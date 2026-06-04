import type { RegexToolCallConfig } from "../config.js";

export type ParsedToolCall = {
	name: string;
	arguments: Record<string, string | number | boolean>;
};

/** Parse one raw tool-call block using model-configured JavaScript regular expressions. */
export function parseRegexToolCall(config: RegexToolCallConfig, text: string): ParsedToolCall | undefined {
	const toolCall = new RegExp(config.toolCallRegex, config.flags).exec(text);
	if (!toolCall) return undefined;
	const groups = toolCall.groups ?? {};
	const name = groups.name ?? toolCall[1];
	const args = groups.args ?? toolCall[2] ?? "";
	if (!name) return undefined;
	return { name, arguments: parseArguments(config, args) };
}

function parseArguments(config: RegexToolCallConfig, args: string): ParsedToolCall["arguments"] {
	const values: ParsedToolCall["arguments"] = {};
	const regex = new RegExp(config.argumentRegex, addGlobalFlag(config.flags));
	for (const match of args.matchAll(regex)) {
		const groups = match.groups ?? {};
		const key = groups.key ?? match[1];
		const rawValue = groups.quoted ?? groups.value ?? groups.bare ?? match[2] ?? match[3] ?? "";
		if (key) values[key] = castValue(rawValue.trim());
	}
	return values;
}

function castValue(value: string): string | number | boolean {
	if (/^-?\d+$/.test(value)) return Number.parseInt(value, 10);
	if (/^-?(?:\d+\.\d*|\d*\.\d+)(?:[eE][+-]?\d+)?$/.test(value) || /^-?\d+[eE][+-]?\d+$/.test(value)) return Number.parseFloat(value);
	if (/^(true|false)$/i.test(value)) return value.toLowerCase() === "true";
	if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) return value.slice(1, -1);
	return value;
}

function addGlobalFlag(flags = ""): string {
	return flags.includes("g") ? flags : `${flags}g`;
}
