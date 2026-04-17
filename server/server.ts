import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { existsSync, readFileSync } from "node:fs";
import { promises as fs } from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import { getQualifiedResumeFilePath, getProjectConfigView } from "../lib/project-config";
import { processResumeInboxForJob } from "../lib/resume-inbox-processor";
import {
	getResumeInboxJobDirectoryPath,
	getResumeInboxRootDirectoryPath
} from "../lib/resume-inbox-paths";
import {
	getReadyProjectSettings,
	mapWithConcurrency,
	screenResumeBuffer
} from "../lib/screening-service";
import {
	appendProcessedInboxFiles,
	appendScreenings,
	createJob,
	deleteJobById,
	deleteScreeningById,
	getJobById,
	getRuntimeSettings,
	getUploadFilePath,
	listJobs,
	listScreeningsByJob,
	updateJobById,
	updateRuntimeSettings
} from "../lib/store";
import {
	jobPayloadSchema,
	runtimeSettingsSchema,
	type JobProfile,
	type ScreeningRecord
} from "../lib/types";

const publicDirectoryPath = path.join(process.cwd(), "public");
const defaultPort = 3000;
const screeningConcurrencyLimit = 5;

/** 从项目根目录读取 `.env`，并把未设置的键写入当前进程环境变量。 */
function loadEnvFile(): void {
	const envFilePath = path.join(process.cwd(), ".env");

	if (!existsSync(envFilePath)) {
		return;
	}

	const envFileContent = readFileSync(envFilePath, "utf8");
	const envLines = envFileContent.split(/\r?\n/);

	for (const envLine of envLines) {
		const trimmedLine = envLine.trim();

		if (!trimmedLine || trimmedLine.startsWith("#")) {
			continue;
		}

		const normalizedLine = trimmedLine.startsWith("export ")
			? trimmedLine.slice("export ".length)
			: trimmedLine;
		const separatorIndex = normalizedLine.indexOf("=");

		if (separatorIndex <= 0) {
			continue;
		}

		const key = normalizedLine.slice(0, separatorIndex).trim();
		const rawValue = normalizedLine.slice(separatorIndex + 1).trim();

		if (!key || process.env[key] !== undefined) {
			continue;
		}

		process.env[key] = parseEnvValue(rawValue);
	}
}

/** 解析 `.env` 中的单个值，支持去除首尾引号和 `\n` 转义。 */
function parseEnvValue(rawValue: string): string {
	if (
		(rawValue.startsWith('"') && rawValue.endsWith('"')) ||
		(rawValue.startsWith("'") && rawValue.endsWith("'"))
	) {
		return rawValue.slice(1, -1).replace(/\\n/g, "\n");
	}

	return rawValue;
}

/** 把 Node 请求头转换为 Fetch Request 可接受的 `Headers` 对象。 */
function createRequestHeaders(
	headers: IncomingMessage["headers"]
): Headers {
	const requestHeaders = new Headers();

	for (const [headerName, headerValue] of Object.entries(headers)) {
		if (Array.isArray(headerValue)) {
			for (const value of headerValue) {
				requestHeaders.append(headerName, value);
			}
			continue;
		}

		if (typeof headerValue === "string") {
			requestHeaders.set(headerName, headerValue);
		}
	}

	return requestHeaders;
}

/** 将原生 Node 请求包装为 Web Request，便于统一使用 `json()` 与 `formData()`。 */
function createWebRequest(req: IncomingMessage, url: URL): Request {
	const requestInit: RequestInit & { duplex?: "half" } = {
		method: req.method ?? "GET",
		headers: createRequestHeaders(req.headers)
	};

	if (req.method !== "GET" && req.method !== "HEAD") {
		requestInit.body = Readable.toWeb(req) as BodyInit;
		requestInit.duplex = "half";
	}

	return new Request(url.toString(), requestInit);
}

/** 向客户端返回 JSON，并统一写入状态码与响应头。 */
function sendJson(
	res: ServerResponse,
	statusCode: number,
	payload: unknown
): void {
	const responseBody = JSON.stringify(payload);
	res.writeHead(statusCode, {
		"Content-Type": "application/json; charset=utf-8",
		"Cache-Control": "no-store",
		"Content-Length": Buffer.byteLength(responseBody)
	});
	res.end(responseBody);
}

/** 向客户端返回静态文件内容，并根据后缀设置基础 MIME 类型。 */
async function sendStaticFile(
	res: ServerResponse,
	filePath: string
): Promise<void> {
	try {
		const fileBuffer = await fs.readFile(filePath);
		res.writeHead(200, {
			"Content-Type": getContentTypeByFilePath(filePath),
			"Cache-Control": "no-store",
			"Content-Length": fileBuffer.length
		});
		res.end(fileBuffer);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") {
			sendJson(res, 404, { error: "页面不存在。" });
			return;
		}

		throw error;
	}
}

/** 根据文件路径后缀返回基础响应类型，供静态文件分发复用。 */
function getContentTypeByFilePath(filePath: string): string {
	if (filePath.endsWith(".css")) {
		return "text/css; charset=utf-8";
	}

	if (filePath.endsWith(".js")) {
		return "application/javascript; charset=utf-8";
	}

	if (filePath.endsWith(".html")) {
		return "text/html; charset=utf-8";
	}

	return "application/octet-stream";
}

/** 读取 JSON 请求体，并在非法 JSON 时抛出标准错误。 */
async function readJsonBody<T>(req: IncomingMessage, url: URL): Promise<T> {
	try {
		return (await createWebRequest(req, url).json()) as T;
	} catch {
		throw new Error("请求体不是合法的 JSON。");
	}
}

/** 校验上传文件是否都是 PDF，避免非目标文件进入筛选流程。 */
function assertPdfFiles(files: File[]): void {
	for (const file of files) {
		const isPdf =
			file.type === "application/pdf" ||
			file.name.toLowerCase().endsWith(".pdf");

		if (!isPdf) {
			throw new Error(`文件 ${file.name} 不是 PDF。`);
		}
	}
}

/** 过滤同一岗位下已经存在的文件名和本次批次内重复的文件名。 */
function splitFilesByDuplicateFileName(
	files: File[],
	existingFileNames: Set<string>
): {
	uniqueFiles: File[];
	skippedFileNames: string[];
} {
	const seenFileNames = new Set(existingFileNames);
	const uniqueFiles: File[] = [];
	const skippedFileNames: string[] = [];

	for (const file of files) {
		if (seenFileNames.has(file.name)) {
			skippedFileNames.push(file.name);
			continue;
		}

		seenFileNames.add(file.name);
		uniqueFiles.push(file);
	}

	return {
		uniqueFiles,
		skippedFileNames
	};
}

/** 处理单份上传的 PDF 简历，并返回可直接入库的筛选记录。 */
async function screenUploadedResume(params: {
	file: File;
	jobId: string;
	job: JobProfile;
}): Promise<ScreeningRecord> {
	return screenResumeBuffer({
		jobId: params.jobId,
		job: params.job,
		settings: getReadyProjectSettings(),
		fileName: params.file.name,
		buffer: Buffer.from(await params.file.arrayBuffer())
	});
}

/** 处理项目配置读取接口，返回前端展示所需的固定配置与运行时配置。 */
async function handleGetSettings(res: ServerResponse): Promise<void> {
	const runtimeSettings = await getRuntimeSettings();
	sendJson(
		res,
		200,
		getProjectConfigView({
			runtimeSettings
		})
	);
}

/** 处理运行时配置更新接口，并同步准备投递目录结构。 */
async function handlePutSettings(
	req: IncomingMessage,
	res: ServerResponse,
	url: URL
): Promise<void> {
	try {
		const body = await readJsonBody<unknown>(req, url);
		const runtimeSettings = runtimeSettingsSchema.parse(body);
		const resumeInboxRootDirectoryPath = getResumeInboxRootDirectoryPath(
			runtimeSettings.resumeInboxDirectoryPath
		);
		await fs.mkdir(resumeInboxRootDirectoryPath, { recursive: true });
		const jobs = await listJobs();

		for (const job of jobs) {
			await fs.mkdir(
				getResumeInboxJobDirectoryPath({
					resumeInboxDirectoryPath: runtimeSettings.resumeInboxDirectoryPath,
					jobTitle: job.title
				}),
				{
					recursive: true
				}
			);
		}

		await updateRuntimeSettings(runtimeSettings);
		sendJson(
			res,
			200,
			getProjectConfigView({
				runtimeSettings
			})
		);
	} catch (error) {
		const message =
			error instanceof Error ? error.message : "更新项目运行时配置失败。";
		sendJson(res, 400, { error: message });
	}
}

/** 返回所有岗位配置，供岗位列表和筛选岗位下拉框复用。 */
async function handleGetJobs(res: ServerResponse): Promise<void> {
	const jobs = await listJobs();
	sendJson(res, 200, { jobs });
}

/** 创建新的岗位配置，并返回创建后的完整岗位对象。 */
async function handlePostJobs(
	req: IncomingMessage,
	res: ServerResponse,
	url: URL
): Promise<void> {
	try {
		const body = await readJsonBody<unknown>(req, url);
		const payload = jobPayloadSchema.parse(body);
		const job = await createJob(payload);
		sendJson(res, 200, { job });
	} catch (error) {
		const message =
			error instanceof Error ? error.message : "创建岗位配置失败。";
		sendJson(res, 400, { error: message });
	}
}

/** 更新指定岗位，并在岗位不存在时返回 404。 */
async function handlePutJob(
	req: IncomingMessage,
	res: ServerResponse,
	url: URL,
	jobId: string
): Promise<void> {
	try {
		const body = await readJsonBody<unknown>(req, url);
		const payload = jobPayloadSchema.parse(body);
		const job = await updateJobById(jobId, payload);

		if (!job) {
			sendJson(res, 404, { error: "岗位不存在。" });
			return;
		}

		sendJson(res, 200, { job });
	} catch (error) {
		const message =
			error instanceof Error ? error.message : "更新岗位配置失败。";
		sendJson(res, 400, { error: message });
	}
}

/** 删除指定岗位，并级联清理该岗位下的筛选记录。 */
async function handleDeleteJob(
	res: ServerResponse,
	jobId: string
): Promise<void> {
	const deleted = await deleteJobById(jobId);

	if (!deleted) {
		sendJson(res, 404, { error: "岗位不存在。" });
		return;
	}

	sendJson(res, 200, { deletedJobId: jobId });
}

/** 返回指定岗位的历史筛选结果列表。 */
async function handleGetJobResults(
	res: ServerResponse,
	jobId: string
): Promise<void> {
	const job = await getJobById(jobId);

	if (!job) {
		sendJson(res, 404, { error: "岗位不存在。" });
		return;
	}

	const screenings = await listScreeningsByJob(jobId);
	sendJson(res, 200, { screenings });
}

/** 删除单条筛选结果，并同步尝试清理本地原始 PDF 和归档文件。 */
async function handleDeleteJobResult(
	res: ServerResponse,
	jobId: string,
	screeningId: string
): Promise<void> {
	const job = await getJobById(jobId);

	if (!job) {
		sendJson(res, 404, { error: "岗位不存在。" });
		return;
	}

	const deletedScreening = await deleteScreeningById(jobId, screeningId);

	if (!deletedScreening) {
		sendJson(res, 404, { error: "筛选记录不存在。" });
		return;
	}

	try {
		await fs.unlink(getUploadFilePath(deletedScreening.storedFileName));
	} catch {
		// 文件可能已被手工删除，接口仍然视为成功。
	}

	if (deletedScreening.archivedFileName) {
		try {
			await fs.unlink(
				getQualifiedResumeFilePath(jobId, deletedScreening.archivedFileName)
			);
		} catch {
			// 文件可能已被手工删除，接口仍然视为成功。
		}
	}

	sendJson(res, 200, { deletedScreeningId: screeningId });
}

/** 执行简历筛选接口，并在有上传文件时优先处理上传内容。 */
async function handlePostScreen(
	req: IncomingMessage,
	res: ServerResponse,
	url: URL
): Promise<void> {
	try {
		const request = createWebRequest(req, url);
		const formData = await request.formData();
		const jobId = formData.get("jobId");

		if (typeof jobId !== "string" || !jobId) {
			throw new Error("请选择岗位后再开始筛选。");
		}

		const job = await getJobById(jobId);

		if (!job) {
			throw new Error("岗位不存在，无法执行筛选。");
		}

		const files = formData
			.getAll("files")
			.filter((value): value is File => value instanceof File);

		assertPdfFiles(files);

		if (files.length > 0) {
			const existingScreenings = await listScreeningsByJob(job.id);
			const existingFileNames = new Set(
				existingScreenings.map((screening) => screening.fileName)
			);
			const { uniqueFiles, skippedFileNames } = splitFilesByDuplicateFileName(
				files,
				existingFileNames
			);
			const screenings = await mapWithConcurrency(
				uniqueFiles,
				screeningConcurrencyLimit,
				async (file) => {
					const screening = await screenUploadedResume({
						file,
						jobId: job.id,
						job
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

			sendJson(res, 200, {
				screenings,
				skippedFileNames
			});
			return;
		}

		const inboxScreeningPayload = await processResumeInboxForJob({
			job,
			settings: getReadyProjectSettings()
		});
		sendJson(res, 200, {
			screenings: inboxScreeningPayload.screenings,
			skippedFileNames: []
		});
	} catch (error) {
		const message =
			error instanceof Error ? error.message : "简历筛选流程执行失败。";
		sendJson(res, 400, { error: message });
	}
}

/** 根据请求路径分发到静态资源或 API 处理器。 */
async function handleRequest(
	req: IncomingMessage,
	res: ServerResponse
): Promise<void> {
	const requestUrl = new URL(
		req.url ?? "/",
		`http://${req.headers.host ?? `localhost:${defaultPort}`}`
	);
	const pathname = decodeURIComponent(requestUrl.pathname);

	if (req.method === "GET" && pathname === "/") {
		await sendStaticFile(res, path.join(publicDirectoryPath, "index.html"));
		return;
	}

	if (req.method === "GET" && (pathname === "/styles.css" || pathname === "/app.js")) {
		await sendStaticFile(res, path.join(publicDirectoryPath, pathname.slice(1)));
		return;
	}

	if (req.method === "GET" && pathname === "/api/settings") {
		await handleGetSettings(res);
		return;
	}

	if (req.method === "PUT" && pathname === "/api/settings") {
		await handlePutSettings(req, res, requestUrl);
		return;
	}

	if (req.method === "GET" && pathname === "/api/jobs") {
		await handleGetJobs(res);
		return;
	}

	if (req.method === "POST" && pathname === "/api/jobs") {
		await handlePostJobs(req, res, requestUrl);
		return;
	}

	if (req.method === "POST" && pathname === "/api/screen") {
		await handlePostScreen(req, res, requestUrl);
		return;
	}

	const jobResultDeletionMatch = pathname.match(
		/^\/api\/jobs\/([^/]+)\/results\/([^/]+)$/
	);

	if (req.method === "DELETE" && jobResultDeletionMatch) {
		await handleDeleteJobResult(
			res,
			jobResultDeletionMatch[1],
			jobResultDeletionMatch[2]
		);
		return;
	}

	const jobResultsMatch = pathname.match(/^\/api\/jobs\/([^/]+)\/results$/);

	if (req.method === "GET" && jobResultsMatch) {
		await handleGetJobResults(res, jobResultsMatch[1]);
		return;
	}

	const jobMatch = pathname.match(/^\/api\/jobs\/([^/]+)$/);

	if (jobMatch) {
		if (req.method === "PUT") {
			await handlePutJob(req, res, requestUrl, jobMatch[1]);
			return;
		}

		if (req.method === "DELETE") {
			await handleDeleteJob(res, jobMatch[1]);
			return;
		}
	}

	if (pathname.startsWith("/api/")) {
		sendJson(res, 404, { error: "接口不存在。" });
		return;
	}

	sendJson(res, 404, { error: "页面不存在。" });
}

/** 启动本地 HTTP 服务，并输出访问地址供用户直接打开。 */
function startServer(): void {
	const configuredPort = Number(process.env.PORT ?? String(defaultPort));
	const port = Number.isInteger(configuredPort) ? configuredPort : defaultPort;
	const host = process.env.HOST?.trim() || "0.0.0.0";
	const server = createServer((req, res) => {
		void handleRequest(req, res).catch((error) => {
			console.error(error);
			sendJson(res, 500, { error: "服务端处理请求失败。" });
		});
	});

	server.listen(port, host, () => {
		console.log(`Server running at http://localhost:${port}`);
	});
}

loadEnvFile();
startServer();
