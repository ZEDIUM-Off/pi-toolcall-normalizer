import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { CONFIG_PATH, loadConfig, type ToolcallNormalizerConfig } from "./config.js";
import { streamNormalizedOpenAI } from "./openaiStream.js";

const MODELS_JSON_PATH = join(homedir(), ".pi", "agent", "models.json");

type ModelsJson = {
	providers?: Record<string, Record<string, unknown> & { models?: Array<Record<string, unknown> & { id?: unknown }> }>;
};

export default async function (pi: ExtensionAPI) {
	const config = await loadConfig();
	const modelsJson = await readModelsJson();
	verifyConfiguredModelsExist(config, modelsJson);

	for (const provider of config.providers) {
		const providerDef = modelsJson.providers?.[provider.providerId];
		if (!providerDef) continue;

		const api = `${provider.providerId}-toolcall-normalizer`;
		pi.registerProvider(provider.providerId, {
			...providerDef,
			api,
			streamSimple: streamNormalizedOpenAI,
			models: (providerDef.models ?? []).map((model) => ({ ...model, api })),
		} as never);
	}
}

async function readModelsJson(): Promise<ModelsJson> {
	const raw = await readFile(MODELS_JSON_PATH, "utf8").catch((error: unknown) => {
		throw new Error(
			`pi-toolcall-normalizer: cannot read ${MODELS_JSON_PATH}; remote/model definitions must stay in models.json. ${error instanceof Error ? error.message : String(error)}`,
		);
	});
	return JSON.parse(raw) as ModelsJson;
}

function verifyConfiguredModelsExist(config: ToolcallNormalizerConfig, modelsJson: ModelsJson) {
	const missing: string[] = [];
	for (const provider of config.providers) {
		const configuredProvider = modelsJson.providers?.[provider.providerId];
		if (!configuredProvider) {
			missing.push(`${provider.providerId}/*`);
			continue;
		}
		const modelIds = new Set((configuredProvider.models ?? []).map((model) => model.id).filter((id): id is string => typeof id === "string"));
		for (const model of provider.models) if (!modelIds.has(model.modelId)) missing.push(`${provider.providerId}/${model.modelId}`);
	}
	if (missing.length) {
		throw new Error(
			`pi-toolcall-normalizer: normalization rules in ${CONFIG_PATH} target models missing from ${MODELS_JSON_PATH}: ${missing.join(", ")}`,
		);
	}
}
