import type { SettingsConfig } from "./types";

/** 从环境变量读取模型配置，并统一做空白清理。 */
export function getEnvSettings(): SettingsConfig {
	return {
		baseUrl: process.env.OPENAI_BASE_URL?.trim() ?? "",
		apiKey: process.env.OPENAI_API_KEY?.trim() ?? "",
		model: process.env.OPENAI_MODEL?.trim() ?? ""
	};
}
