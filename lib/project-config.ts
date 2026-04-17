import path from "node:path";
import projectConfig from "../project.config";
import { getEnvSettings } from "./env";
import {
	projectConfigSchema,
	type ProjectConfig,
	type ProjectConfigView,
	type RuntimeSettings
} from "./types";

/** 校验并返回项目内的固定配置，避免运行时读取到非法字段。 */
function getValidatedProjectConfig(): ProjectConfig {
	return projectConfigSchema.parse(projectConfig);
}

/** 返回归档目录的绝对路径，项目配置中支持填写相对路径。 */
export function getQualifiedResumeDirectoryPath(): string {
	const config = getValidatedProjectConfig();
	return path.resolve(process.cwd(), config.qualifiedResumeDirectoryPath);
}

/** 返回某个岗位对应的归档子目录，避免不同岗位下同名文件互相覆盖。 */
export function getQualifiedResumeJobDirectoryPath(jobId: string): string {
	return path.join(getQualifiedResumeDirectoryPath(), jobId);
}

/** 返回归档后 PDF 的绝对路径，文件名沿用原始上传文件名。 */
export function getQualifiedResumeFilePath(
	jobId: string,
	fileName: string
): string {
	return path.join(getQualifiedResumeJobDirectoryPath(jobId), fileName);
}

/** 返回前端可展示的项目配置信息，并隐藏 API Key 明文。 */
export function getProjectConfigView(params: {
	runtimeSettings: RuntimeSettings;
}): ProjectConfigView {
	const config = getValidatedProjectConfig();
	const envSettings = getEnvSettings();

	return {
		settings: {
			baseUrl: envSettings.baseUrl,
			apiKey: "",
			model: envSettings.model
		},
		apiKeyConfigured: envSettings.apiKey.length > 0,
		qualifiedResumeDirectoryPath: config.qualifiedResumeDirectoryPath,
		runtimeSettings: params.runtimeSettings
	};
}
