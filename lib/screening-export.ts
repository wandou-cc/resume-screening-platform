import path from "node:path";
import { promises as fs } from "node:fs";
import * as XLSX from "xlsx";
import { normalizeJobTitleAsDirectoryName } from "./job-directory-name";
import type { JobProfile, ScreeningRecord } from "./types";

const screeningExportDirectoryPath = path.join(process.cwd(), "data", "exports");
const screeningExportSheetName = "筛选结果";

/** 返回岗位筛选结果工作簿的绝对路径，文件名直接使用岗位名称目录名。 */
export function getJobScreeningWorkbookPath(jobTitle: string): string {
	return path.join(
		screeningExportDirectoryPath,
		`${normalizeJobTitleAsDirectoryName(jobTitle)}.xlsx`
	);
}

/** 将筛选结论转换为 Excel 中展示的中文标签。 */
function formatWorkbookVerdictLabel(
	verdict: ScreeningRecord["overallVerdict"]
): string {
	if (verdict === "fit") {
		return "高度匹配";
	}

	if (verdict === "partial") {
		return "部分匹配";
	}

	return "不匹配";
}

/** 将原因数组整理为 Excel 单元格中的多行文本，便于直接查看。 */
function formatWorkbookReasons(reasons: string[]): string {
	return reasons.join("\n");
}

/** 按分数和处理时间排序导出数据，确保高分候选人优先排在前面。 */
function sortScreeningsForWorkbook(
	screenings: ScreeningRecord[]
): ScreeningRecord[] {
	return [...screenings].sort((left, right) => {
		if (right.score !== left.score) {
			return right.score - left.score;
		}

		return right.createdAt.localeCompare(left.createdAt);
	});
}

/** 将筛选记录转换为 Excel 行对象，字段名直接对应导出表头。 */
function buildWorkbookRows(
	screenings: ScreeningRecord[]
): Array<Record<string, string | number>> {
	return sortScreeningsForWorkbook(screenings).map((screening) => ({
		姓名: screening.candidateName,
		手机号: screening.phoneNumber,
		简历文件名: screening.fileName,
		分数: screening.score,
		结论: formatWorkbookVerdictLabel(screening.overallVerdict),
		总评: screening.summary,
		符合原因: formatWorkbookReasons(screening.fitReasons),
		不符合原因: formatWorkbookReasons(screening.unfitReasons),
		处理时间: screening.createdAt
	}));
}

/** 删除岗位对应的导出工作簿，不存在时忽略，供岗位删除或改名时复用。 */
export async function deleteJobScreeningWorkbookByTitle(
	jobTitle: string
): Promise<void> {
	try {
		await fs.unlink(getJobScreeningWorkbookPath(jobTitle));
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
			throw error;
		}
	}
}

/** 将工作簿编码为 xlsx 二进制并写入磁盘，避免依赖库内部的环境探测保存逻辑。 */
async function writeWorkbookToDisk(
	workbook: XLSX.WorkBook,
	workbookPath: string
): Promise<void> {
	const workbookBuffer = XLSX.write(workbook, {
		bookType: "xlsx",
		type: "buffer"
	}) as Buffer;

	await fs.writeFile(workbookPath, workbookBuffer);
}

/** 按岗位当前全部筛选结果重建工作簿；无结果时删除旧文件，避免残留过期导出。 */
export async function syncJobScreeningWorkbook(params: {
	job: JobProfile;
	screenings: ScreeningRecord[];
}): Promise<void> {
	const workbookPath = getJobScreeningWorkbookPath(params.job.title);

	if (params.screenings.length === 0) {
		await deleteJobScreeningWorkbookByTitle(params.job.title);
		return;
	}

	await fs.mkdir(screeningExportDirectoryPath, { recursive: true });

	const worksheet = XLSX.utils.json_to_sheet(buildWorkbookRows(params.screenings));
	worksheet["!cols"] = [
		{ wch: 16 },
		{ wch: 18 },
		{ wch: 32 },
		{ wch: 10 },
		{ wch: 12 },
		{ wch: 40 },
		{ wch: 50 },
		{ wch: 50 },
		{ wch: 24 }
	];

	const workbook = XLSX.utils.book_new();
	XLSX.utils.book_append_sheet(workbook, worksheet, screeningExportSheetName);
	await writeWorkbookToDisk(workbook, workbookPath);
}
