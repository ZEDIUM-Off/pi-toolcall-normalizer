import { describe, expect, it } from "vitest";
import { defaultConfig } from "../src/config.js";
import { parseRegexToolCall } from "../src/parsers/index.js";

const gemmaRegexConfig = defaultConfig.providers[0].models[0];

describe("parseRegexToolCall", () => {
	it("parses Gemma-style ls path with configured regex", () => {
		expect(parseRegexToolCall(gemmaRegexConfig, '<|tool_call>call:ls{path:<|"|>.<|"|>}<tool_call|>')).toEqual({
			name: "ls",
			arguments: { path: "." },
		});
	});

	it("parses Gemma-style bash command and integer timeout with configured regex", () => {
		expect(parseRegexToolCall(gemmaRegexConfig, '<|tool_call>call:bash{command:<|"|>pwd<|"|>,timeout:10}<tool_call|>')).toEqual({
			name: "bash",
			arguments: { command: "pwd", timeout: 10 },
		});
	});

	it("preserves embedded shell quotes in Gemma string arguments", () => {
		expect(parseRegexToolCall(gemmaRegexConfig, '<|tool_call>call:bash{command:<|"|>git commit -m "Initial commit: Add project files"<|"|>}<tool_call|>')).toEqual({
			name: "bash",
			arguments: { command: 'git commit -m "Initial commit: Add project files"' },
		});
	});

	it("supports named regex groups", () => {
		expect(parseRegexToolCall({
			toolCallRegex: String.raw`tool:(?<name>\w+)\((?<args>.*?)\)`,
			argumentRegex: String.raw`(?<key>\w+)=(?<value>[^,)]*)`,
			maxBufferChars: 100,
		}, "tool:test(count=2,enabled=true,ratio=1.5)")).toEqual({
			name: "test",
			arguments: { count: 2, enabled: true, ratio: 1.5 },
		});
	});
});
