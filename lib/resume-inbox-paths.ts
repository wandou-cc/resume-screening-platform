import { promises as fs } from "node:fs";
import path from "node:path";
import { normalizeJobTitleAsDirectoryName } from "./job-directory-name";
import type { JobProfile, RuntimeSettings } from "./types";

/** 返回简历投递根目录的绝对路径，支持相对项目根目录填写。 */
export function getResumeInboxRootDirectoryPath(
	resumeInboxDirectoryPath: string
): string {
	return path.resolve(process.cwd(), resumeInboxDirectoryPath);
}

/** 返回某个岗位对应的简历投递目录绝对路径，目录名按岗位名称生成。 */
export function getResumeInboxJobDirectoryPath(params: {
	resumeInboxDirectoryPath: string;
	jobTitle: string;
}): string {
	return path.join(
		getResumeInboxRootDirectoryPath(params.resumeInboxDirectoryPath),
		normalizeJobTitleAsDirectoryName(params.jobTitle)
	);
}

/** 确保指定岗位的简历投递目录已经存在，方便用户直接放入 PDF。 */
export async function ensureResumeInboxDirectoryForJob(
	runtimeSettings: RuntimeSettings,
	job: JobProfile
): Promise<void> {
	await fs.mkdir(
		getResumeInboxJobDirectoryPath({
			resumeInboxDirectoryPath: runtimeSettings.resumeInboxDirectoryPath,
			jobTitle: job.title
		}),
		{ recursive: true }
	);
}

/** 当岗位名称变更时，把原有投递目录迁移到新的岗位名称目录。 */
export async function renameResumeInboxDirectoryForJob(params: {
	runtimeSettings: RuntimeSettings;
	previousJobTitle: string;
	targetJobTitle: string;
}): Promise<void> {
	const previousDirectoryPath = getResumeInboxJobDirectoryPath({
		resumeInboxDirectoryPath: params.runtimeSettings.resumeInboxDirectoryPath,
		jobTitle: params.previousJobTitle
	});
	const targetDirectoryPath = getResumeInboxJobDirectoryPath({
		resumeInboxDirectoryPath: params.runtimeSettings.resumeInboxDirectoryPath,
		jobTitle: params.targetJobTitle
	});

	if (previousDirectoryPath === targetDirectoryPath) {
		await fs.mkdir(targetDirectoryPath, { recursive: true });
		return;
	}

	try {
		await fs.access(previousDirectoryPath);
	} catch {
		await fs.mkdir(targetDirectoryPath, { recursive: true });
		return;
	}

	try {
		await fs.access(targetDirectoryPath);
		throw new Error(`目标投递目录已存在：${targetDirectoryPath}`);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
			throw error;
		}
	}

	await fs.rename(previousDirectoryPath, targetDirectoryPath);
}
