import {
	type Api,
	type AssistantMessage,
	type AssistantMessageEventStream,
	calculateCost,
	type Context,
	createAssistantMessageEventStream,
	type Message,
	type Model,
	type SimpleStreamOptions,
	type Tool,
} from "@earendil-works/pi-ai";
import { getModelNormalizer, type RegexToolCallConfig } from "./config.js";
import { parseRegexToolCall } from "./parsers/index.js";

type OpenAIChunk = {
	choices?: Array<{
		delta?: { content?: string | null };
		finish_reason?: string | null;
	}>;
	usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
};

const COMPLETION_PATH = "/chat/completions";

/** Stream an OpenAI-compatible chat completion and normalize configured raw tool-call formats. */
export function streamNormalizedOpenAI(
	model: Model<Api>,
	context: Context,
	options?: SimpleStreamOptions,
): AssistantMessageEventStream {
	const stream = createAssistantMessageEventStream();

	void (async () => {
		const output = createAssistantMessage(model);
		let textIndex: number | undefined;
		let textBuffer = "";
		let probeBuffer = "";
		let probing = true;
		let emittedToolCall = false;
		const normalizer = getModelNormalizer(model.provider, model.id);

		try {
			stream.push({ type: "start", partial: output });

			for await (const chunk of streamOpenAIChunks(model, context, options)) {
				applyUsage(output, chunk);
				const delta = chunk.choices?.[0]?.delta?.content ?? "";
				if (!delta) continue;

				if (normalizer && probing) {
					probeBuffer += delta;
					if (parseRegexToolCall(normalizer, probeBuffer)) {
						emitToolCall(stream, output, normalizer, probeBuffer);
						emittedToolCall = true;
						probing = false;
						continue;
					}
					if (probeBuffer.length < normalizer.maxBufferChars) continue;

					probing = false;
					textIndex = startText(stream, output);
					textBuffer += probeBuffer;
					appendText(stream, output, textIndex, probeBuffer);
					probeBuffer = "";
					continue;
				}

				if (!emittedToolCall) {
					textIndex ??= startText(stream, output);
					textBuffer += delta;
					appendText(stream, output, textIndex, delta);
				}
			}

			if (probing && probeBuffer && !emittedToolCall) {
				textIndex = startText(stream, output);
				textBuffer += probeBuffer;
				appendText(stream, output, textIndex, probeBuffer);
			}
			if (textIndex !== undefined) stream.push({ type: "text_end", contentIndex: textIndex, content: textBuffer, partial: output });

			output.stopReason = emittedToolCall ? "toolUse" : "stop";
			calculateCost(model, output.usage);
			stream.push({ type: "done", reason: output.stopReason, message: output });
			stream.end();
		} catch (error) {
			output.stopReason = options?.signal?.aborted ? "aborted" : "error";
			output.errorMessage = error instanceof Error ? error.message : String(error);
			stream.push({ type: "error", reason: output.stopReason, error: output });
			stream.end();
		}
	})();

	return stream;
}

function createAssistantMessage(model: Model<Api>): AssistantMessage {
	return {
		role: "assistant",
		content: [],
		api: model.api,
		provider: model.provider,
		model: model.id,
		usage: {
			input: 0,
			output: 0,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: 0,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
		},
		stopReason: "stop",
		timestamp: Date.now(),
	};
}

async function* streamOpenAIChunks(model: Model<Api>, context: Context, options?: SimpleStreamOptions): AsyncGenerator<OpenAIChunk> {
	if (!model.baseUrl) throw new Error(`pi-toolcall-normalizer: model ${model.provider}/${model.id} has no baseUrl; configure it in ~/.pi/agent/models.json`);
	const response = await fetch(`${trimSlash(model.baseUrl)}${COMPLETION_PATH}`, {
		method: "POST",
		headers: {
			"Content-Type": "application/json",
			...(options?.apiKey && options.apiKey !== "none" ? { Authorization: `Bearer ${options.apiKey}` } : {}),
			...options?.headers,
		},
		body: JSON.stringify(await maybeRewritePayload(createPayload(model, context, options), model, options)),
		signal: options?.signal,
	});

	await options?.onResponse?.({ status: response.status, headers: Object.fromEntries(response.headers.entries()) }, model);
	if (!response.ok) throw new Error(`OpenAI-compatible upstream failed (${response.status}): ${await response.text()}`);
	if (!response.body) throw new Error("OpenAI-compatible upstream returned no response body");

	const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
	let buffer = "";
	try {
		while (true) {
			const { done, value } = await reader.read();
			if (done) break;
			buffer += value;
			let separatorIndex: number;
			while ((separatorIndex = buffer.search(/\r?\n\r?\n/)) >= 0) {
				const frame = buffer.slice(0, separatorIndex);
				buffer = buffer.slice(separatorIndex + (buffer[separatorIndex] === "\r" ? 4 : 2));
				const parsed = parseSseFrame(frame);
				if (parsed === "[DONE]") return;
				if (parsed) yield parsed;
			}
		}
	} finally {
		reader.releaseLock();
	}
}

function createPayload(model: Model<Api>, context: Context, options?: SimpleStreamOptions) {
	return {
		model: model.id,
		messages: convertMessages(context.messages, context.systemPrompt),
		tools: context.tools?.map(convertTool),
		tool_choice: context.tools?.length ? "auto" : undefined,
		stream: true,
		stream_options: { include_usage: true },
		max_tokens: options?.maxTokens ?? model.maxTokens,
		temperature: options?.temperature,
	};
}

async function maybeRewritePayload(payload: unknown, model: Model<Api>, options?: SimpleStreamOptions) {
	return (await options?.onPayload?.(payload, model)) ?? payload;
}

function convertMessages(messages: Message[], systemPrompt?: string) {
	const converted: unknown[] = systemPrompt ? [{ role: "system", content: systemPrompt }] : [];
	for (const message of messages) {
		if (message.role === "user") converted.push({ role: "user", content: stringifyContent(message.content) });
		else if (message.role === "assistant") converted.push({
			role: "assistant",
			content: message.content.filter((c) => c.type === "text").map((c) => c.text).join("\n") || null,
			tool_calls: message.content.filter((c) => c.type === "toolCall").map((c) => ({
				id: c.id,
				type: "function",
				function: { name: c.name, arguments: JSON.stringify(c.arguments) },
			})),
		});
		else converted.push({
			role: "tool",
			tool_call_id: message.toolCallId,
			name: message.toolName,
			content: stringifyContent(message.content),
		});
	}
	return converted;
}

function stringifyContent(content: Message["content"]): string {
	return typeof content === "string" ? content : content.map((c) => (c.type === "text" ? c.text : "[image]")).join("\n");
}

function convertTool(tool: Tool) {
	return { type: "function", function: { name: tool.name, description: tool.description, parameters: tool.parameters } };
}

function parseSseFrame(frame: string): OpenAIChunk | "[DONE]" | undefined {
	const data = frame
		.split(/\r?\n/)
		.filter((line) => line.startsWith("data:"))
		.map((line) => line.slice(5).trimStart())
		.join("\n");
	if (!data) return undefined;
	if (data === "[DONE]") return "[DONE]";
	return JSON.parse(data) as OpenAIChunk;
}

function startText(stream: AssistantMessageEventStream, output: AssistantMessage): number {
	output.content.push({ type: "text", text: "" });
	const contentIndex = output.content.length - 1;
	stream.push({ type: "text_start", contentIndex, partial: output });
	return contentIndex;
}

function appendText(stream: AssistantMessageEventStream, output: AssistantMessage, contentIndex: number, delta: string) {
	const block = output.content[contentIndex];
	if (block?.type === "text") block.text += delta;
	stream.push({ type: "text_delta", contentIndex, delta, partial: output });
}

function emitToolCall(stream: AssistantMessageEventStream, output: AssistantMessage, config: RegexToolCallConfig, raw: string) {
	const parsed = parseRegexToolCall(config, raw);
	if (!parsed) throw new Error(`Could not parse regex tool call: ${raw}`);
	const id = `call_${Date.now().toString(36)}`;
	const toolCall = { type: "toolCall" as const, id, name: parsed.name, arguments: parsed.arguments };
	output.content.push(toolCall);
	const contentIndex = output.content.length - 1;
	stream.push({ type: "toolcall_start", contentIndex, partial: output });
	stream.push({ type: "toolcall_delta", contentIndex, delta: JSON.stringify(parsed.arguments), partial: output });
	stream.push({ type: "toolcall_end", contentIndex, toolCall, partial: output });
}

function applyUsage(output: AssistantMessage, chunk: OpenAIChunk) {
	if (!chunk.usage) return;
	output.usage.input = chunk.usage.prompt_tokens ?? output.usage.input;
	output.usage.output = chunk.usage.completion_tokens ?? output.usage.output;
	output.usage.totalTokens = chunk.usage.total_tokens ?? output.usage.input + output.usage.output;
}

function trimSlash(value: string): string {
	return value.replace(/\/+$/, "");
}
