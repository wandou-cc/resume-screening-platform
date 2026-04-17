/** 把岗位名称转换为可用于目录名的稳定字符串，避免非法字符导致路径创建失败。 */
export function normalizeJobTitleAsDirectoryName(jobTitle: string): string {
	const normalizedJobTitle = jobTitle
		.trim()
		.replace(/[\\/:*?"<>|]/g, "_")
		.replace(/\s+/g, " ")
		.replace(/[. ]+$/g, "")
		.trim();

	if (!normalizedJobTitle) {
		throw new Error("岗位名称无法作为目录名，请调整岗位名称。");
	}

	return normalizedJobTitle;
}
