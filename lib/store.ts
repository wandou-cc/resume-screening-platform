import { promises as fs } from "node:fs";
import path from "node:path";
import { normalizeJobTitleAsDirectoryName } from "./job-directory-name";
import {
	deleteJobScreeningWorkbookByTitle,
	syncJobScreeningWorkbook
} from "./screening-export";
import {
	ensureResumeInboxDirectoryForJob,
	renameResumeInboxDirectoryForJob
} from "./resume-inbox-paths";
import type {
	JobProfile,
	JobRequirement,
	ProcessedInboxFileRecord,
	RuntimeSettings,
	ScreeningRecord,
	StoreData
} from "./types";

const dataDirectoryPath = path.join(process.cwd(), "data");
const uploadDirectoryPath = path.join(dataDirectoryPath, "uploads");
const storeFilePath = path.join(dataDirectoryPath, "store.json");
const defaultRuntimeSettings: RuntimeSettings = {
	resumeInboxDirectoryPath: "data/inbox",
	screeningScoreThreshold: 70
};
let storeMutationQueue: Promise<void> = Promise.resolve();

/** 创建一份新的默认存储对象，避免共享引用导致写入串改。 */
function createEmptyStore(): StoreData {
	return {
		runtimeSettings: {
			resumeInboxDirectoryPath: defaultRuntimeSettings.resumeInboxDirectoryPath,
			screeningScoreThreshold: defaultRuntimeSettings.screeningScoreThreshold
		},
		processedInboxFiles: [],
		jobs: [],
		screenings: []
	};
}

/** 确保本地数据目录、上传目录和存储文件都已准备完成。 */
async function ensureStoreReady(): Promise<void> {
	await fs.mkdir(dataDirectoryPath, { recursive: true });
	await fs.mkdir(uploadDirectoryPath, { recursive: true });

	try {
		await fs.access(storeFilePath);
	} catch {
		await fs.writeFile(
			storeFilePath,
			JSON.stringify(createEmptyStore(), null, 2),
			"utf8"
		);
	}
}

/** 读取本地存储文件，并在缺失时自动初始化默认结构。 */
async function readStore(): Promise<StoreData> {
	await ensureStoreReady();
	const raw = await fs.readFile(storeFilePath, "utf8");
	const parsed = JSON.parse(raw) as Partial<StoreData>;

	return {
		runtimeSettings: {
			resumeInboxDirectoryPath:
				typeof parsed.runtimeSettings?.resumeInboxDirectoryPath === "string"
					? parsed.runtimeSettings.resumeInboxDirectoryPath
					: defaultRuntimeSettings.resumeInboxDirectoryPath,
			screeningScoreThreshold:
				typeof parsed.runtimeSettings?.screeningScoreThreshold === "number"
					? parsed.runtimeSettings.screeningScoreThreshold
					: defaultRuntimeSettings.screeningScoreThreshold
		},
		processedInboxFiles: (parsed.processedInboxFiles ?? [])
			.filter(
				(record): record is ProcessedInboxFileRecord =>
					typeof record?.jobId === "string" &&
					typeof record?.fileName === "string" &&
					typeof record?.processedAt === "string"
			)
			.map((record) => ({
				jobId: record.jobId,
				fileName: record.fileName,
				processedAt: record.processedAt
			})),
		jobs: (parsed.jobs ?? [])
			.filter(
				(job): job is JobProfile =>
					typeof job?.id === "string" &&
					typeof job?.title === "string" &&
					Array.isArray(job?.requirements) &&
					typeof job?.createdAt === "string" &&
					typeof job?.updatedAt === "string"
			)
			.map((job) => ({
				id: job.id,
				title: job.title,
				requirements: job.requirements
					.filter(
						(requirement) =>
							typeof requirement?.id === "string" &&
							typeof requirement?.text === "string"
					)
					.map((requirement) => ({
						id: requirement.id,
						text: requirement.text,
						weight:
							typeof (requirement as JobRequirement).weight === "number" &&
							Number.isInteger((requirement as JobRequirement).weight) &&
							(requirement as JobRequirement).weight > 0
								? (requirement as JobRequirement).weight
								: 1
					})),
				createdAt: job.createdAt,
				updatedAt: job.updatedAt
			})),
		screenings: (parsed.screenings ?? []).map((screening) => ({
			...screening,
			candidateName:
				typeof screening.candidateName === "string"
					? screening.candidateName
					: "",
			phoneNumber:
				typeof screening.phoneNumber === "string"
					? screening.phoneNumber
					: "",
			archivedFileName:
				typeof screening.archivedFileName === "string"
					? screening.archivedFileName
					: null
		}))
	};
}

/** 将完整存储对象写回本地文件。 */
async function writeStore(store: StoreData): Promise<void> {
	await ensureStoreReady();
	await fs.writeFile(storeFilePath, JSON.stringify(store, null, 2), "utf8");
}

/** 串行执行本地存储写操作，避免并发处理时出现落盘覆盖。 */
async function runExclusiveStoreMutation<TResult>(
	mutation: () => Promise<TResult>
): Promise<TResult> {
	const previousQueue = storeMutationQueue;
	let releaseQueue: () => void = () => undefined;
	storeMutationQueue = new Promise<void>((resolve) => {
		releaseQueue = resolve;
	});

	await previousQueue;

	try {
		return await mutation();
	} finally {
		releaseQueue();
	}
}

/** 按岗位编号重建对应的 Excel 导出文件，确保每次落盘后导出内容同步更新。 */
async function syncScreeningWorkbooksByJobIds(
	store: StoreData,
	jobIds: string[]
): Promise<void> {
	const uniqueJobIds = [...new Set(jobIds)];

	for (const jobId of uniqueJobIds) {
		const job = store.jobs.find((item) => item.id === jobId);

		if (!job) {
			continue;
		}

		await syncJobScreeningWorkbook({
			job,
			screenings: store.screenings.filter((screening) => screening.jobId === jobId)
		});
	}
}

/** 检查岗位名称是否可作为目录名使用，并阻止创建重名岗位。 */
function assertJobTitleAvailable(
	jobs: JobProfile[],
	title: string,
	excludedJobId?: string
): void {
	const targetDirectoryName = normalizeJobTitleAsDirectoryName(title);

	const duplicatedJob = jobs.find(
		(job) =>
			job.id !== excludedJobId &&
			normalizeJobTitleAsDirectoryName(job.title) === targetDirectoryName
	);

	if (duplicatedJob) {
		throw new Error("岗位名称对应的目录已存在，请使用不同的岗位名称。");
	}
}

/** 返回当前本地保存的运行时配置。 */
export async function getRuntimeSettings(): Promise<RuntimeSettings> {
	const store = await readStore();
	return store.runtimeSettings;
}

/** 更新运行时配置，供下次人工审核时读取新的投递根目录。 */
export async function updateRuntimeSettings(
	runtimeSettings: RuntimeSettings
): Promise<RuntimeSettings> {
	return runExclusiveStoreMutation(async () => {
		const store = await readStore();
		store.runtimeSettings = runtimeSettings;
		await writeStore(store);
		return store.runtimeSettings;
	});
}

/** 按更新时间倒序返回所有岗位配置。 */
export async function listJobs(): Promise<JobProfile[]> {
	const store = await readStore();
	return [...store.jobs].sort((left, right) =>
		right.updatedAt.localeCompare(left.updatedAt)
	);
}

/** 根据岗位编号读取岗位配置，未找到时返回 null。 */
export async function getJobById(jobId: string): Promise<JobProfile | null> {
	const store = await readStore();
	return store.jobs.find((job) => job.id === jobId) ?? null;
}

/** 创建新的岗位配置，并为每条岗位要求分配独立编号。 */
export async function createJob(payload: {
	title: string;
	requirements: Array<{
		text: string;
		weight: number;
	}>;
}): Promise<JobProfile> {
	return runExclusiveStoreMutation(async () => {
		const store = await readStore();
		const now = new Date().toISOString();
		assertJobTitleAvailable(store.jobs, payload.title);

		const job: JobProfile = {
			id: crypto.randomUUID(),
			title: payload.title,
			requirements: payload.requirements.map((requirement) => ({
				id: crypto.randomUUID(),
				text: requirement.text,
				weight: requirement.weight
			})),
			createdAt: now,
			updatedAt: now
		};

		store.jobs.unshift(job);
		await ensureResumeInboxDirectoryForJob(store.runtimeSettings, job);
		await writeStore(store);
		return job;
	});
}

/** 更新指定岗位配置，并整体替换岗位要求列表。 */
export async function updateJobById(
	jobId: string,
	payload: {
		title: string;
		requirements: Array<{
			text: string;
		weight: number;
		}>;
	}
): Promise<JobProfile | null> {
	return runExclusiveStoreMutation(async () => {
		const store = await readStore();
		const target = store.jobs.find((job) => job.id === jobId);

		if (!target) {
			return null;
		}

		assertJobTitleAvailable(store.jobs, payload.title, jobId);
		const previousJobTitle = target.title;
		target.title = payload.title;
		target.requirements = payload.requirements.map((requirement) => ({
			id: crypto.randomUUID(),
			text: requirement.text,
			weight: requirement.weight
		}));
		target.updatedAt = new Date().toISOString();

		await renameResumeInboxDirectoryForJob({
			runtimeSettings: store.runtimeSettings,
			previousJobTitle,
			targetJobTitle: target.title
		});
		await writeStore(store);

		if (previousJobTitle !== target.title) {
			await deleteJobScreeningWorkbookByTitle(previousJobTitle);
		}

		await syncScreeningWorkbooksByJobIds(store, [jobId]);
		return target;
	});
}

/** 删除指定岗位，并级联删除该岗位下的筛选记录。 */
export async function deleteJobById(jobId: string): Promise<boolean> {
	return runExclusiveStoreMutation(async () => {
		const store = await readStore();
		const deletedJob = store.jobs.find((job) => job.id === jobId);
		const originalJobCount = store.jobs.length;
		store.jobs = store.jobs.filter((job) => job.id !== jobId);
		store.processedInboxFiles = store.processedInboxFiles.filter(
			(record) => record.jobId !== jobId
		);
		store.screenings = store.screenings.filter(
			(screening) => screening.jobId !== jobId
		);

		if (store.jobs.length === originalJobCount) {
			return false;
		}

		await writeStore(store);

		if (deletedJob) {
			await deleteJobScreeningWorkbookByTitle(deletedJob.title);
		}

		return true;
	});
}

/** 按创建时间倒序返回指定岗位的筛选记录。 */
export async function listScreeningsByJob(
	jobId: string
): Promise<ScreeningRecord[]> {
	const store = await readStore();
	return store.screenings
		.filter((screening) => screening.jobId === jobId)
		.sort((left, right) => right.createdAt.localeCompare(left.createdAt));
}

/** 追加保存新的简历筛选记录。 */
export async function appendScreenings(
	screenings: ScreeningRecord[]
): Promise<void> {
	if (screenings.length === 0) {
		return;
	}

	await runExclusiveStoreMutation(async () => {
		const store = await readStore();
		store.screenings = [...screenings, ...store.screenings];
		await writeStore(store);
		await syncScreeningWorkbooksByJobIds(
			store,
			screenings.map((screening) => screening.jobId)
		);
	});
}

/** 返回指定岗位已经处理过的投递文件名列表。 */
export async function listProcessedInboxFilesByJob(
	jobId: string
): Promise<ProcessedInboxFileRecord[]> {
	const store = await readStore();
	return store.processedInboxFiles.filter((record) => record.jobId === jobId);
}

/** 追加保存已处理的投递文件名，避免目录扫描重复处理。 */
export async function appendProcessedInboxFiles(
	records: ProcessedInboxFileRecord[]
): Promise<void> {
	if (records.length === 0) {
		return;
	}

	await runExclusiveStoreMutation(async () => {
		const store = await readStore();
		const existingKeys = new Set(
			store.processedInboxFiles.map(
				(record) => `${record.jobId}::${record.fileName}`
			)
		);
		const deduplicatedRecords = records.filter((record) => {
			const recordKey = `${record.jobId}::${record.fileName}`;

			if (existingKeys.has(recordKey)) {
				return false;
			}

			existingKeys.add(recordKey);
			return true;
		});

		if (deduplicatedRecords.length === 0) {
			return;
		}

		store.processedInboxFiles = [
			...deduplicatedRecords,
			...store.processedInboxFiles
		];
		await writeStore(store);
	});
}

/** 删除指定岗位下的一条筛选记录，成功时返回被删除的记录。 */
export async function deleteScreeningById(
	jobId: string,
	screeningId: string
): Promise<ScreeningRecord | null> {
	return runExclusiveStoreMutation(async () => {
		const store = await readStore();
		const screening = store.screenings.find(
			(item) => item.jobId === jobId && item.id === screeningId
		);

		if (!screening) {
			return null;
		}

		store.screenings = store.screenings.filter((item) => item.id !== screeningId);
		await writeStore(store);
		await syncScreeningWorkbooksByJobIds(store, [jobId]);
		return screening;
	});
}

/** 返回上传目录路径，供保存 PDF 原件时复用。 */
export function getUploadDirectoryPath(): string {
	return uploadDirectoryPath;
}

/** 返回上传 PDF 的绝对路径，供删除原件时复用。 */
export function getUploadFilePath(storedFileName: string): string {
	return path.join(uploadDirectoryPath, storedFileName);
}
