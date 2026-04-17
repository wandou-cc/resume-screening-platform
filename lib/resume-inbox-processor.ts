import path from "node:path";
import { promises as fs } from "node:fs";
import {
	appendProcessedInboxFiles,
	appendScreenings,
	getRuntimeSettings,
	listProcessedInboxFilesByJob,
	listScreeningsByJob
} from "./store";
import { mapWithConcurrency, screenResumeBuffer } from "./screening-service";
import { getResumeInboxJobDirectoryPath } from "./resume-inbox-paths";
import type {
	JobProfile,
	ProcessedInboxFileRecord,
	ScreeningRecord,
	SettingsConfig
} from "./types";

/** 扫描单个岗位的投递目录，并返回本次真正需要处理的 PDF 文件。 */
async function collectPendingInboxFiles(job: JobProfile): Promise<{
	pendingFiles: Array<{
		fileName: string;
		filePath: string;
	}>;
	processedInboxFiles: ProcessedInboxFileRecord[];
}> {
	const runtimeSettings = await getRuntimeSettings();
	const inboxDirectoryPath = getResumeInboxJobDirectoryPath({
		resumeInboxDirectoryPath: runtimeSettings.resumeInboxDirectoryPath,
		jobTitle: job.title
	});
	await fs.mkdir(inboxDirectoryPath, { recursive: true });

	const directoryEntries = await fs.readdir(inboxDirectoryPath, {
		withFileTypes: true
	});
	const processedFileNameSet = new Set(
		(await listProcessedInboxFilesByJob(job.id)).map((record) => record.fileName)
	);
	const screeningFileNameSet = new Set(
		(await listScreeningsByJob(job.id)).map((screening) => screening.fileName)
	);
	const pendingFiles: Array<{
		fileName: string;
		filePath: string;
	}> = [];
	const processedInboxFiles: ProcessedInboxFileRecord[] = [];

	for (const entry of directoryEntries) {
		if (!entry.isFile()) {
			continue;
		}

		const fileName = entry.name;

		if (!fileName.toLowerCase().endsWith(".pdf")) {
			continue;
		}

		if (processedFileNameSet.has(fileName)) {
			continue;
		}

		if (screeningFileNameSet.has(fileName)) {
			processedInboxFiles.push({
				jobId: job.id,
				fileName,
				processedAt: new Date().toISOString()
			});
			continue;
		}

		pendingFiles.push({
			fileName,
			filePath: path.join(inboxDirectoryPath, fileName)
		});
	}

	return {
		pendingFiles,
		processedInboxFiles
	};
}

/** 在一次人工审核触发时，顺手处理该岗位目录下尚未处理的 PDF 简历。 */
export async function processResumeInboxForJob(params: {
	job: JobProfile;
	settings: SettingsConfig;
}): Promise<{
	screenings: ScreeningRecord[];
}> {
	const collectedFiles = await collectPendingInboxFiles(params.job);
	await appendProcessedInboxFiles(collectedFiles.processedInboxFiles);

	if (collectedFiles.pendingFiles.length === 0) {
		return {
			screenings: []
		};
	}

	const screenings = await mapWithConcurrency(
		collectedFiles.pendingFiles,
		5,
		async (pendingFile) => {
			const screening = await screenResumeBuffer({
				jobId: params.job.id,
				job: params.job,
				settings: params.settings,
				fileName: pendingFile.fileName,
				buffer: await fs.readFile(pendingFile.filePath)
			});
			await appendScreenings([screening]);
			await appendProcessedInboxFiles([
				{
					jobId: screening.jobId,
					fileName: screening.fileName,
					processedAt: screening.createdAt
				}
			]);
			return screening;
		}
	);

	return {
		screenings
	};
}
