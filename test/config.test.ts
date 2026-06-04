import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { defaultConfig, loadConfig } from "../src/config.js";

let tempDir: string | undefined;

afterEach(async () => {
	if (tempDir) await rm(tempDir, { recursive: true, force: true });
	tempDir = undefined;
});

describe("loadConfig", () => {
	it("creates the default regex-only config when missing", async () => {
		tempDir = await mkdtemp(join(tmpdir(), "pi-toolcall-normalizer-"));
		const configPath = join(tempDir, ".pi", "toolcall-normalizer.json");

		await expect(loadConfig(configPath)).resolves.toEqual(defaultConfig);
		await expect(readFile(configPath, "utf8")).resolves.toContain('"toolCallRegex"');
	});

	it("loads regex mapping per existing provider/model", async () => {
		tempDir = await mkdtemp(join(tmpdir(), "pi-toolcall-normalizer-"));
		const configPath = join(tempDir, "toolcall-normalizer.json");
		await writeFile(
			configPath,
			JSON.stringify({
				providers: [
					{
						providerId: "spark-local",
						models: [
							{
								modelId: "model-a",
								toolCallRegex: "tool:(\\w+)\\{(.*?)\\}",
								argumentRegex: "(\\w+):([^,}]*)",
								maxBufferChars: 100,
							},
						],
					},
				],
			}),
			"utf8",
		);

		await expect(loadConfig(configPath)).resolves.toMatchObject({
			providers: [{ providerId: "spark-local", models: [{ modelId: "model-a", maxBufferChars: 100 }] }],
		});
	});
});
