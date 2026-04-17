import { promises as fs } from "node:fs";
import path from "node:path";
import { getEnvSettings } from "./env";
import { screenResumeWithModel } from "./openai";
import { extractPdfText } from "./pdf";
import {
	getQualifiedResumeFilePath,
	getQualifiedResumeJobDirectoryPath
} from "./project-config";
import { getRuntimeSettings, getUploadDirectoryPath, getUploadFilePath } from "./store";
import type {
	JobProfile,
	ScreeningRecord,
	ScreeningVerdict,
	SettingsConfig
} from "./types";

const fitVerdictScoreFactor = 1;
const partialVerdictScoreFactor = 0.5;
const fitScoreThreshold = 80;
const partialScoreThreshold = 50;

/** 检查模型配置是否完整，缺失时直接抛出可读错误。 */
export function assertSettingsReady(settings: SettingsConfig): void {
	if (!settings.baseUrl || !settings.apiKey || !settings.model) {
		throw new Error("请先在 .env 中完整填写 OPENAI_BASE_URL、OPENAI_API_KEY 和 OPENAI_MODEL。");
	}
}

/** 返回当前环境变量中的模型设置，并校验其完整性。 */
export function getReadyProjectSettings(): SettingsConfig {
	const settings = getEnvSettings();
	assertSettingsReady(settings);
	return settings;
}

/** 检查文件名是否为 PDF，避免非目标文件进入筛选流程。 */
export function assertPdfFileName(fileName: string): void {
	if (!fileName.toLowerCase().endsWith(".pdf")) {
		throw new Error(`文件 ${fileName} 不是 PDF。`);
	}
}

/** 将单条岗位要求的匹配结论转换为分值系数，供加权评分复用。 */
function getVerdictScoreFactor(verdict: ScreeningVerdict): number {
	if (verdict === "fit") {
		return fitVerdictScoreFactor;
	}

	if (verdict === "partial") {
		return partialVerdictScoreFactor;
	}

	return 0;
}

/** 校验模型返回的逐条判断是否完整覆盖全部岗位要求，并按编号顺序返回。 */
function buildSortedRequirementAssessments(
	job: JobProfile,
	requirementAssessments: Array<{
		requirementIndex: number;
		verdict: ScreeningVerdict;
		reason: string;
	}>
): Array<{
	requirementIndex: number;
	verdict: ScreeningVerdict;
	reason: string;
}> {
	if (requirementAssessments.length !== job.requirements.length) {
		throw new Error("模型返回的岗位要求判断条数不完整。");
	}

	const assessmentByIndex = new Map(
		requirementAssessments.map((assessment) => [
			assessment.requirementIndex,
			assessment
		])
	);

	return job.requirements.map((_, index) => {
		const requirementIndex = index + 1;
		const assessment = assessmentByIndex.get(requirementIndex);

		if (!assessment) {
			throw new Error(`模型未返回第 ${requirementIndex} 条岗位要求的判断结果。`);
		}

		return assessment;
	});
}

/** 根据岗位权重和逐条判断结果计算最终得分，并归一化到 0 到 100。 */
function calculateWeightedScore(
	job: JobProfile,
	sortedRequirementAssessments: Array<{
		requirementIndex: number;
		verdict: ScreeningVerdict;
		reason: string;
	}>
): number {
	const totalWeight = job.requirements.reduce(
		(sum, requirement) => sum + requirement.weight,
		0
	);

	const matchedWeight = sortedRequirementAssessments.reduce(
		(sum, assessment, index) =>
			sum +
			job.requirements[index].weight * getVerdictScoreFactor(assessment.verdict),
		0
	);

	return Math.round((matchedWeight / totalWeight) * 100);
}

/** 根据最终分数生成统一结论标签，确保同一套分数区间对应同一类结果。 */
function calculateOverallVerdict(score: number): ScreeningVerdict {
	if (score >= fitScoreThreshold) {
		return "fit";
	}

	if (score >= partialScoreThreshold) {
		return "partial";
	}

	return "unfit";
}

/** 把逐条判断整理为前端展示用的符合原因和不符合原因。 */
function buildReasonCollections(
	job: JobProfile,
	sortedRequirementAssessments: Array<{
		requirementIndex: number;
		verdict: ScreeningVerdict;
		reason: string;
	}>
): {
	fitReasons: string[];
	unfitReasons: string[];
} {
	const fitReasons: string[] = [];
	const unfitReasons: string[] = [];

	for (const assessment of sortedRequirementAssessments) {
		const requirement = job.requirements[assessment.requirementIndex - 1];
		const requirementPrefix = `【权重 ${requirement.weight}】${requirement.text}`;

		if (assessment.verdict === "fit") {
			fitReasons.push(`${requirementPrefix}：${assessment.reason}`);
			continue;
		}

		if (assessment.verdict === "partial") {
			unfitReasons.push(`${requirementPrefix}：部分满足，${assessment.reason}`);
			continue;
		}

		unfitReasons.push(`${requirementPrefix}：${assessment.reason}`);
	}

	return {
		fitReasons,
		unfitReasons
	};
}

/** 为保存到 uploads 目录的 PDF 生成稳定且不冲突的文件名。 */
function buildStoredPdfName(originalName: string): string {
	const extension = path.extname(originalName).toLowerCase() || ".pdf";
	return `${crypto.randomUUID()}${extension}`;
}

/** 把简历原始二进制写入本地 uploads 目录，并返回保存后的文件名。 */
async function saveResumeBuffer(fileName: string, buffer: Buffer): Promise<string> {
	const uploadDirectoryPath = getUploadDirectoryPath();
	await fs.mkdir(uploadDirectoryPath, { recursive: true });

	const storedFileName = buildStoredPdfName(fileName);
	await fs.writeFile(path.join(uploadDirectoryPath, storedFileName), buffer);
	return storedFileName;
}

/** 当分数严格大于阈值时，把原始 PDF 复制到岗位对应的归档目录。 */
async function archiveQualifiedResume(params: {
	jobId: string;
	fileName: string;
	storedFileName: string;
	score: number;
}): Promise<string | null> {
	const runtimeSettings = await getRuntimeSettings();
	const screeningScoreThreshold = runtimeSettings.screeningScoreThreshold;

	if (params.score <= screeningScoreThreshold) {
		return null;
	}

	const qualifiedResumeJobDirectoryPath = getQualifiedResumeJobDirectoryPath(
		params.jobId
	);
	await fs.mkdir(qualifiedResumeJobDirectoryPath, { recursive: true });
	await fs.copyFile(
		getUploadFilePath(params.storedFileName),
		getQualifiedResumeFilePath(params.jobId, params.fileName)
	);

	return params.fileName;
}

/** 使用给定的 PDF 二进制内容执行一次完整筛选，并返回可直接入库的记录。 */
export async function screenResumeBuffer(params: {
	jobId: string;
	job: JobProfile;
	settings: SettingsConfig;
	fileName: string;
	buffer: Buffer;
}): Promise<ScreeningRecord> {
	assertPdfFileName(params.fileName);
	const storedFileName = await saveResumeBuffer(params.fileName, params.buffer);
	const resumeText = await extractPdfText(params.buffer);
	const modelResult = await screenResumeWithModel(
		params.settings,
		params.job,
		resumeText
	);
	const sortedRequirementAssessments = buildSortedRequirementAssessments(
		params.job,
		modelResult.requirementAssessments
	);
	const score = calculateWeightedScore(params.job, sortedRequirementAssessments);
	const overallVerdict = calculateOverallVerdict(score);
	const reasonCollections = buildReasonCollections(
		params.job,
		sortedRequirementAssessments
	);
	const archivedFileName = await archiveQualifiedResume({
		jobId: params.jobId,
		fileName: params.fileName,
		storedFileName,
		score
	});

	return {
		id: crypto.randomUUID(),
		jobId: params.jobId,
		fileName: params.fileName,
		storedFileName,
		archivedFileName,
		candidateName: modelResult.candidateName,
		phoneNumber: modelResult.phoneNumber,
		createdAt: new Date().toISOString(),
		score,
		overallVerdict,
		summary: modelResult.summary,
		fitReasons: reasonCollections.fitReasons,
		unfitReasons: reasonCollections.unfitReasons
	};
}

/** 按固定并发上限执行异步任务，并保持返回结果顺序与输入一致。 */
export async function mapWithConcurrency<TInput, TResult>(
	items: TInput[],
	concurrency: number,
	mapper: (item: TInput, index: number) => Promise<TResult>
): Promise<TResult[]> {
	const results = new Array<TResult>(items.length);
	let cursorIndex = 0;

	async function runWorker(): Promise<void> {
		while (cursorIndex < items.length) {
			const currentIndex = cursorIndex;
			cursorIndex += 1;
			results[currentIndex] = await mapper(items[currentIndex], currentIndex);
		}
	}

	const workerCount = Math.min(concurrency, items.length);
	await Promise.all(
		Array.from({ length: workerCount }, () => runWorker())
	);

	return results;
}
