import { mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export type RegexToolCallConfig = {
	/** Regex matching one complete raw tool call. Use named groups `name` and `args`, or capture groups 1 and 2. */
	toolCallRegex: string;
	/** Regex matching arguments inside the args group. Use named groups `key`, `quoted`, `value`/`bare`, or capture groups. */
	argumentRegex: string;
	/** JavaScript regex flags. `g` is added automatically for argument parsing. */
	flags?: string;
	/** Max buffered response prefix before falling back to normal text. */
	maxBufferChars: number;
};

export type ModelNormalizerConfig = RegexToolCallConfig & {
	modelId: string;
};

export type ProviderNormalizerConfig = {
	/** Existing provider id from ~/.pi/agent/models.json, e.g. `spark-local`. */
	providerId: string;
	models: ModelNormalizerConfig[];
};

export type ToolcallNormalizerConfig = {
	providers: ProviderNormalizerConfig[];
};

export const CONFIG_PATH = join(homedir(), ".pi", "toolcall-normalizer.json");

export const defaultConfig: ToolcallNormalizerConfig = {
	providers: [
		{
			providerId: "spark-local",
			models: [
				{
					modelId: "google/gemma-4-E2B-it",
					toolCallRegex: String.raw`<\|tool_call>call:([A-Za-z_]\w*)\{([\s\S]*?)\}<tool_call\|>`,
					argumentRegex: String.raw`([A-Za-z_]\w*):(?:<\|"\|>([\s\S]*?)<\|"\|>|([^,}]*))`,
					flags: "",
					maxBufferChars: 4096,
				},
			],
		},
	],
};

let activeConfig = defaultConfig;

/** Load regex-only normalization rules from ~/.pi/toolcall-normalizer.json. Remote/model definitions stay in ~/.pi/agent/models.json. */
export async function loadConfig(path = CONFIG_PATH): Promise<ToolcallNormalizerConfig> {
	await ensureConfigFile(path);
	const parsed = JSON.parse(await readFile(path, "utf8")) as unknown;
	activeConfig = validateConfig(parsed, path);
	return activeConfig;
}

export function getConfig(): ToolcallNormalizerConfig {
	return activeConfig;
}

export function getModelNormalizer(providerId: string, modelId: string): ModelNormalizerConfig | undefined {
	return activeConfig.providers.find((provider) => provider.providerId === providerId)?.models.find((model) => model.modelId === modelId);
}

async function ensureConfigFile(path: string) {
	try {
		await readFile(path, "utf8");
	} catch (error) {
		if (!isNodeError(error) || error.code !== "ENOENT") throw error;
		await mkdir(dirname(path), { recursive: true });
		await writeFile(path, `${JSON.stringify(defaultConfig, null, "\t")}\n`, "utf8");
	}
}

function validateConfig(value: unknown, path: string): ToolcallNormalizerConfig {
	if (!isRecord(value)) throw new Error(`Invalid toolcall normalizer config at ${path}: root must be an object`);
	if (!Array.isArray(value.providers) || value.providers.length === 0) {
		throw new Error(`Invalid toolcall normalizer config at ${path}: providers must be a non-empty array`);
	}
	return { providers: value.providers.map((provider, index) => validateProvider(provider, `${path}:providers[${index}]`)) };
}

function validateProvider(value: unknown, path: string): ProviderNormalizerConfig {
	if (!isRecord(value)) throw new Error(`Invalid toolcall normalizer config at ${path}: provider must be an object`);
	if (!Array.isArray(value.models) || value.models.length === 0) throw new Error(`Invalid toolcall normalizer config at ${path}: models must be a non-empty array`);
	return {
		providerId: requiredString(value, "providerId", path),
		models: value.models.map((model, index) => validateModel(model, `${path}:models[${index}]`)),
	};
}

function validateModel(value: unknown, path: string): ModelNormalizerConfig {
	if (!isRecord(value)) throw new Error(`Invalid toolcall normalizer config at ${path}: model must be an object`);
	const model = {
		modelId: requiredString(value, "modelId", path),
		toolCallRegex: requiredString(value, "toolCallRegex", path),
		argumentRegex: requiredString(value, "argumentRegex", path),
		flags: typeof value.flags === "string" ? value.flags : "",
		maxBufferChars: typeof value.maxBufferChars === "number" ? value.maxBufferChars : 4096,
	};
	compileRegex(model.toolCallRegex, model.flags, `${path}.toolCallRegex`);
	compileRegex(model.argumentRegex, addGlobalFlag(model.flags), `${path}.argumentRegex`);
	if (!Number.isInteger(model.maxBufferChars) || model.maxBufferChars <= 0) throw new Error(`Invalid toolcall normalizer config at ${path}: maxBufferChars must be a positive integer`);
	return model;
}

function requiredString(value: Record<string, unknown>, key: string, path: string): string {
	const field = value[key];
	if (typeof field !== "string" || field.length === 0) throw new Error(`Invalid toolcall normalizer config at ${path}: ${key} must be a non-empty string`);
	return field;
}

function compileRegex(source: string, flags: string, path: string) {
	try {
		new RegExp(source, flags);
	} catch (error) {
		throw new Error(`Invalid toolcall normalizer config at ${path}: ${error instanceof Error ? error.message : String(error)}`);
	}
}

function addGlobalFlag(flags = ""): string {
	return flags.includes("g") ? flags : `${flags}g`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNodeError(error: unknown): error is NodeJS.ErrnoException {
	return error instanceof Error && "code" in error;
}
