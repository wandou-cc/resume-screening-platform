const requirementWeightOptions = [
	{ value: 1, label: "低权重" },
	{ value: 3, label: "中权重" },
	{ value: 5, label: "高权重" }
];

const state = {
	projectConfig: null,
	jobs: [],
	selectedJobId: "",
	jobDraft: createEmptyJobDraft(),
	requirementInput: "",
	requirementWeightInput: "3",
	screenings: [],
	screeningFiles: [],
	notice: null,
	initialLoading: true,
	settingsSaving: false,
	jobSaving: false,
	screeningRunning: false,
	deletingScreeningId: ""
};

const appElement = document.getElementById("app");

/** 创建一个空白岗位草稿，用于新建岗位或重置编辑器。 */
function createEmptyJobDraft() {
	return {
		id: null,
		title: "",
		requirements: []
	};
}

/** 从岗位列表中选择默认岗位，没有岗位时返回空字符串。 */
function resolveSelectedJobId(jobs) {
	return jobs[0]?.id ?? "";
}

/** 将接口响应中的错误信息统一提取为可展示文本。 */
async function readErrorMessage(response) {
	try {
		const payload = await response.json();

		if (payload.error) {
			return payload.error;
		}
	} catch {
		return "请求失败，请稍后重试。";
	}

	return "请求失败，请稍后重试。";
}

/** 发送 JSON 请求，并在接口报错时抛出后端返回的明确信息。 */
async function requestJson(input, init) {
	const response = await fetch(input, init);

	if (!response.ok) {
		throw new Error(await readErrorMessage(response));
	}

	return await response.json();
}

/** 将筛选结论转换为中文标签，便于页面直接展示。 */
function formatVerdictLabel(verdict) {
	if (verdict === "fit") {
		return "高度匹配";
	}

	if (verdict === "partial") {
		return "部分匹配";
	}

	return "不匹配";
}

/** 将 ISO 时间格式化为本地可读的中文时间。 */
function formatDateTime(value) {
	return new Intl.DateTimeFormat("zh-CN", {
		year: "numeric",
		month: "2-digit",
		day: "2-digit",
		hour: "2-digit",
		minute: "2-digit"
	}).format(new Date(value));
}

/** 将原因数组整理为单行预览文本，便于在横向列表中紧凑展示。 */
function formatReasonPreview(reasons, emptyText) {
	if (reasons.length === 0) {
		return emptyText;
	}

	return reasons.join("；");
}

/** 将岗位职责权重格式化为可读标签，便于页面统一展示。 */
function formatRequirementWeightLabel(weight) {
	const matchedWeightOption = requirementWeightOptions.find(
		(option) => option.value === weight
	);

	if (matchedWeightOption) {
		return `${matchedWeightOption.label}（${weight}）`;
	}

	return `自定义权重（${weight}）`;
}

/** 把岗位名称转换为目录名可用的稳定字符串，保持和服务端一致。 */
function normalizeJobTitleAsDirectoryName(jobTitle) {
	const normalizedJobTitle = jobTitle
		.trim()
		.replace(/[\\/:*?"<>|]/g, "_")
		.replace(/\s+/g, " ")
		.replace(/[. ]+$/g, "")
		.trim();

	if (!normalizedJobTitle) {
		return "";
	}

	return normalizedJobTitle;
}

/** 根据投递根目录和岗位编号生成该岗位实际使用的投递子目录文案。 */
function formatJobInboxDirectoryPath(resumeInboxDirectoryPath, jobTitle) {
	return `${resumeInboxDirectoryPath}/${normalizeJobTitleAsDirectoryName(jobTitle)}`;
}

/** 生成筛选完成后的提示文案，明确展示处理数量、去重数量和归档数量。 */
function buildScreeningNotice(params) {
	if (params.screenings.length === 0 && params.skippedFileNames.length === 0) {
		return "本次没有发现新的待处理简历。";
	}

	const archivedCount = params.screenings.filter(
		(screening) => screening.archivedFileName !== null
	).length;

	const messageParts = [
		`已完成 ${params.screenings.length} 份简历筛选`,
		`跳过 ${params.skippedFileNames.length} 份重复文件`,
		`自动归档 ${archivedCount} 份高分简历`
	];

	return `${messageParts.join("，")}。`;
}

/** 对插入 HTML 的动态文本做转义，避免页面结构被用户输入破坏。 */
function escapeHtml(value) {
	return String(value).replace(/[&<>"']/g, (matched) => {
		if (matched === "&") {
			return "&amp;";
		}

		if (matched === "<") {
			return "&lt;";
		}

		if (matched === ">") {
			return "&gt;";
		}

		if (matched === '"') {
			return "&quot;";
		}

		return "&#39;";
	});
}

/** 返回当前被选中的岗位对象，供多个渲染片段共享。 */
function getSelectedJob() {
	return state.jobs.find((job) => job.id === state.selectedJobId) ?? null;
}

/** 计算头部统计数字，保持页面第一屏展示信息即时更新。 */
function getMetrics() {
	return [
		{
			label: "岗位模板",
			value: `${state.jobs.length} 个`
		},
		{
			label: "最近结果",
			value: `${state.screenings.length} 份`
		}
	];
}

/** 按分数和时间排序筛选结果，保证高分候选人优先展示。 */
function getSortedScreenings() {
	return [...state.screenings].sort((left, right) => {
		if (right.score !== left.score) {
			return right.score - left.score;
		}

		return right.createdAt.localeCompare(left.createdAt);
	});
}

/** 把岗位卡片列表渲染为 HTML，供岗位区域复用。 */
function renderJobCards() {
	if (state.jobs.length === 0) {
		return '<div class="empty-state">当前还没有岗位配置。先在右侧录入岗位名称和岗位要求。</div>';
	}

	return state.jobs
		.map((job) => {
			const totalWeight = job.requirements.reduce(
				(sum, requirement) => sum + requirement.weight,
				0
			);

			return `
				<button
					class="job-card"
					data-active="${String(state.selectedJobId === job.id)}"
					data-action="edit-job"
					data-job-id="${escapeHtml(job.id)}"
					type="button"
				>
					<h3 class="job-card-title">${escapeHtml(job.title)}</h3>
					<div class="job-card-meta">
						<div>要求条数：${job.requirements.length}</div>
						<div>总权重：${totalWeight}</div>
						<div>更新时间：${escapeHtml(formatDateTime(job.updatedAt))}</div>
					</div>
				</button>
			`;
		})
		.join("");
}

/** 把岗位要求草稿列表渲染为 HTML，供编辑器区域复用。 */
function renderRequirementItems() {
	if (state.jobDraft.requirements.length === 0) {
		return '<div class="empty-state">还没有岗位要求。每添加一条，筛选时就会逐条核对一次。</div>';
	}

	return state.jobDraft.requirements
		.map(
			(requirement, index) => `
				<div class="requirement-item">
					<span class="requirement-index">${index + 1}</span>
					<div class="requirement-text">
						<div>${escapeHtml(requirement.text)}</div>
						<div class="requirement-meta">
							权重：${escapeHtml(
								formatRequirementWeightLabel(requirement.weight)
							)}
						</div>
					</div>
					<button
						class="button button-danger"
						data-action="remove-requirement"
						data-requirement-id="${escapeHtml(requirement.id)}"
						type="button"
					>
						移除
					</button>
				</div>
			`
		)
		.join("");
}

/** 把筛选结果表格渲染为 HTML，保持页面展示与原有字段一致。 */
function renderResultsTable() {
	const sortedScreenings = getSortedScreenings();

	if (state.initialLoading) {
		return '<div class="empty-state">正在加载项目配置和岗位信息...</div>';
	}

	if (sortedScreenings.length === 0) {
		return '<div class="empty-state">当前岗位还没有筛选结果。先配置岗位并上传 PDF 简历开始筛选。</div>';
	}

	return `
		<div class="results-table-shell">
			<div class="results-table">
				<div class="results-table-head">
					<div>简历</div>
					<div>分数</div>
					<div>结论</div>
					<div>总评</div>
					<div>符合原因</div>
					<div>不符合原因</div>
					<div>处理时间</div>
					<div>操作</div>
				</div>
				<div class="results-table-body">
					${sortedScreenings
						.map(
							(screening) => `
								<article
									class="result-row"
									data-verdict="${escapeHtml(screening.overallVerdict)}"
								>
									<div class="result-cell result-file-cell">
										<div class="result-file-name">${escapeHtml(screening.fileName)}</div>
										${
											screening.archivedFileName
												? '<div class="result-file-hint">已自动归档</div>'
												: ""
										}
									</div>
									<div class="result-cell">
										<div class="score-badge">${screening.score}</div>
									</div>
									<div class="result-cell">
										<span class="result-status">${escapeHtml(
											formatVerdictLabel(screening.overallVerdict)
										)}</span>
									</div>
									<div class="result-cell result-summary-cell">
										${escapeHtml(screening.summary)}
									</div>
									<div class="result-cell result-reason-cell">
										${escapeHtml(
											formatReasonPreview(
												screening.fitReasons,
												"当前模型未给出明确的符合项。"
											)
										)}
									</div>
									<div class="result-cell result-reason-cell">
										${escapeHtml(
											formatReasonPreview(
												screening.unfitReasons,
												"当前模型未给出明确的不符合项。"
											)
										)}
									</div>
									<div class="result-cell result-time-cell">
										${escapeHtml(formatDateTime(screening.createdAt))}
									</div>
									<div class="result-cell result-action-cell">
										<button
											class="button button-danger button-compact"
											data-action="delete-screening"
											data-screening-id="${escapeHtml(screening.id)}"
											type="button"
											${
												state.deletingScreeningId === screening.id
													? "disabled"
													: ""
											}
										>
											${
												state.deletingScreeningId === screening.id
													? "删除中"
													: "删除"
											}
										</button>
									</div>
								</article>
							`
						)
						.join("")}
				</div>
			</div>
		</div>
	`;
}

/** 把整个页面根据当前状态渲染到根节点，并重新绑定事件。 */
function renderApp() {
	const selectedJob = getSelectedJob();
	const metrics = getMetrics();

	appElement.innerHTML = `
		<div class="page-shell">
			<div class="page-grid">
				<section class="panel hero-panel">
					<div>
						<span class="eyebrow">Resume Matching Workbench</span>
						<h1 class="hero-title">
							把 PDF 简历筛选从“翻文件”改成“按岗位要求逐条比对”。
						</h1>
						<p class="hero-copy">
							在同一个本地网页里维护岗位要求、读取 \`.env\` 中的模型配置、批量上传简历，并直接看到符合原因和不符合原因。每条岗位要求都按独立条目保存，方便反复复用与精确匹配。
						</p>
					</div>
					<div class="hero-metrics">
						${metrics
							.map(
								(metric) => `
									<div class="metric">
										<span class="metric-label">${escapeHtml(metric.label)}</span>
										<span class="metric-value">${escapeHtml(metric.value)}</span>
									</div>
								`
							)
							.join("")}
					</div>
				</section>

				<section class="panel">
					<div class="panel-header">
						<div>
							<h2 class="panel-title">项目配置</h2>
							<p class="panel-subtitle">
								模型配置固定读取 \`.env\`。自动归档分数阈值和简历投递根目录保存在项目本地文件，可在当前页面调整；系统会在你点击“开始筛选”且未上传文件时检查对应岗位目录。
							</p>
						</div>
					</div>
					<form class="field-grid" id="runtime-settings-form">
						<label class="field-label">
							Base URL
							<input
								class="field"
								value="${escapeHtml(state.projectConfig?.settings.baseUrl ?? "")}"
								readonly
							/>
						</label>
						<label class="field-label">
							模型名称
							<input
								class="field"
								value="${escapeHtml(state.projectConfig?.settings.model ?? "")}"
								readonly
							/>
						</label>
						<label class="field-label">
							API Key 状态
							<input
								class="field"
								value="${
									state.projectConfig?.apiKeyConfigured
										? "已在 .env 中配置"
										: "未配置"
								}"
								readonly
							/>
						</label>
						<label class="field-label">
							自动归档分数阈值
							<input
								class="field"
								id="screening-threshold-input"
								type="number"
								min="0"
								max="100"
								value="${
									state.projectConfig
										? String(state.projectConfig.runtimeSettings.screeningScoreThreshold)
										: ""
								}"
							/>
						</label>
						<label class="field-label">
							高分简历归档目录
							<input
								class="field"
								value="${escapeHtml(
									state.projectConfig?.qualifiedResumeDirectoryPath ?? ""
								)}"
								readonly
							/>
						</label>
						<label class="field-label">
							简历投递根目录
							<input
								class="field"
								id="resume-inbox-directory-input"
								value="${escapeHtml(
									state.projectConfig?.runtimeSettings.resumeInboxDirectoryPath ?? ""
								)}"
							/>
						</label>
						<div class="notice notice-success">
							分数严格大于阈值的简历，会被复制到归档目录下对应岗位的子目录中。只有当你本次没有上传文件时，系统才会顺带检查
							<code>简历投递根目录/&lt;岗位名称目录名&gt;/</code>
							里的新 PDF。
						</div>
						<div class="button-row">
							<button
								class="button button-primary"
								type="submit"
								${state.settingsSaving ? "disabled" : ""}
							>
								${state.settingsSaving ? "保存中..." : "保存运行时配置"}
							</button>
						</div>
					</form>
				</section>

				<section class="panel">
					<div class="panel-header">
						<div>
							<h2 class="panel-title">岗位要求配置</h2>
							<p class="panel-subtitle">
								岗位要求按条目逐条录入，并为每条职责设置权重。筛选得分会按权重统一计算，不再由模型自由给分。
							</p>
						</div>
						<div class="button-row">
							<button class="button button-secondary" id="new-job-button" type="button">
								新建岗位
							</button>
						</div>
					</div>

					<div class="jobs-layout">
						<div class="job-list">${renderJobCards()}</div>

						<form class="editor-surface" id="job-form">
							<label class="field-label">
								岗位名称
								<input
									class="field"
									id="job-title-input"
									placeholder="例如：后端开发工程师"
									value="${escapeHtml(state.jobDraft.title)}"
								/>
							</label>

							<div class="requirement-row">
								<label class="field-label">
									新增一条岗位要求
									<input
										class="field"
										id="requirement-input"
										placeholder="例如：3 年以上 Node.js 后端开发经验"
										value="${escapeHtml(state.requirementInput)}"
									/>
								</label>
								<div class="requirement-actions">
									<label class="field-label">
										职责权重
										<select class="select" id="requirement-weight-input">
											${requirementWeightOptions
												.map(
													(option) => `
														<option
															value="${String(option.value)}"
															${
																state.requirementWeightInput === String(option.value)
																	? "selected"
																	: ""
															}
														>
															${escapeHtml(option.label)}
														</option>
													`
												)
												.join("")}
										</select>
									</label>
									<button
										class="button button-secondary"
										id="add-requirement-button"
										type="button"
									>
										添加要求
									</button>
								</div>
							</div>

							<div class="requirement-list">${renderRequirementItems()}</div>

							<div class="button-row">
								<button
									class="button button-primary"
									type="submit"
									${state.jobSaving ? "disabled" : ""}
								>
									${state.jobSaving ? "保存中..." : state.jobDraft.id ? "更新岗位" : "创建岗位"}
								</button>
								<button
									class="button button-secondary"
									id="reset-job-button"
									type="button"
								>
									清空编辑器
								</button>
								${
									state.jobDraft.id
										? `
											<button
												class="button button-danger"
												id="delete-job-button"
												type="button"
												${state.jobSaving ? "disabled" : ""}
											>
												删除岗位
											</button>
										`
										: ""
								}
							</div>
						</form>
					</div>
				</section>

				<section class="panel">
					<div class="panel-header">
						<div>
							<h2 class="panel-title">批量筛选 PDF 简历</h2>
							<p class="panel-subtitle">
								选择一个岗位后上传多份 PDF，系统会给出符合原因与不符合原因。服务端会按最多 5 份简历并发执行，并基于文件名跳过重复上传。
							</p>
						</div>
					</div>
					<form class="screening-grid" id="screening-form">
						<div class="field-grid">
							<label class="field-label">
								筛选岗位
								<select class="select" id="selected-job-input">
									<option value="">请选择岗位</option>
									${state.jobs
										.map(
											(job) => `
												<option
													value="${escapeHtml(job.id)}"
													${state.selectedJobId === job.id ? "selected" : ""}
												>
													${escapeHtml(job.title)}
												</option>
											`
										)
										.join("")}
								</select>
							</label>
							<label class="field-label">
								上传 PDF 简历
								<input
									class="field"
									id="screening-files-input"
									type="file"
									accept=".pdf,application/pdf"
									multiple
								/>
							</label>
							<div class="panel-subtitle">
								当前已选择 ${state.screeningFiles.length} 份文件。
							</div>
						</div>
						<div class="field-grid">
							<p class="screening-copy">
								如果你本次上传了文件，系统只处理本次上传内容；如果你本次没有上传文件，系统才会检查当前岗位投递目录中的新 PDF。分数严格大于阈值的简历会自动复制到高分目录；同岗位下已存在同名文件时会直接跳过。
							</p>
							${
								state.projectConfig && selectedJob
									? `
										<div class="notice notice-success">
											当前岗位投递目录：${escapeHtml(
												formatJobInboxDirectoryPath(
													state.projectConfig.runtimeSettings.resumeInboxDirectoryPath,
													selectedJob.title
												)
											)}
										</div>
									`
									: ""
							}
							<div class="button-row">
								<button
									class="button button-primary"
									type="submit"
									${state.screeningRunning || state.initialLoading ? "disabled" : ""}
								>
									${state.screeningRunning ? "筛选中..." : "开始筛选"}
								</button>
							</div>
						</div>
					</form>
				</section>

				<section class="panel" style="grid-column: 1 / -1">
					<div class="panel-header">
						<div>
							<h2 class="panel-title">筛选结果</h2>
							<p class="panel-subtitle">
								结果按当前所选岗位展示，包含总评、匹配得分、符合原因和不符合原因。
							</p>
						</div>
					</div>
					${
						state.notice
							? `
								<div class="notice ${
									state.notice.type === "success"
										? "notice-success"
										: "notice-error"
								}">
									${escapeHtml(state.notice.message)}
								</div>
								<div style="height: 18px"></div>
							`
							: ""
					}
					${renderResultsTable()}
				</section>
			</div>
		</div>
	`;

	bindEventListeners();
}

/** 绑定当前页面中所有交互事件，保证每次重渲染后行为保持可用。 */
function bindEventListeners() {
	document
		.getElementById("runtime-settings-form")
		?.addEventListener("submit", handleSaveRuntimeSettings);
	document
		.getElementById("screening-threshold-input")
		?.addEventListener("input", handleThresholdInput);
	document
		.getElementById("resume-inbox-directory-input")
		?.addEventListener("input", handleResumeInboxDirectoryInput);
	document
		.getElementById("new-job-button")
		?.addEventListener("click", handleResetJob);
	document
		.getElementById("job-form")
		?.addEventListener("submit", handleSaveJob);
	document
		.getElementById("job-title-input")
		?.addEventListener("input", handleJobTitleInput);
	document
		.getElementById("requirement-input")
		?.addEventListener("input", handleRequirementInput);
	document
		.getElementById("requirement-weight-input")
		?.addEventListener("change", handleRequirementWeightInput);
	document
		.getElementById("add-requirement-button")
		?.addEventListener("click", handleAddRequirement);
	document
		.getElementById("reset-job-button")
		?.addEventListener("click", handleResetJob);
	document
		.getElementById("delete-job-button")
		?.addEventListener("click", handleDeleteJob);
	document
		.getElementById("screening-form")
		?.addEventListener("submit", handleSubmitScreening);
	document
		.getElementById("selected-job-input")
		?.addEventListener("change", handleSelectedJobInput);
	document
		.getElementById("screening-files-input")
		?.addEventListener("change", handleScreeningFilesInput);

	for (const element of document.querySelectorAll('[data-action="edit-job"]')) {
		element.addEventListener("click", () => {
			const jobId = element.getAttribute("data-job-id");

			if (!jobId) {
				return;
			}

			const job = state.jobs.find((item) => item.id === jobId);

			if (!job) {
				return;
			}

			handleEditJob(job);
		});
	}

	for (const element of document.querySelectorAll('[data-action="remove-requirement"]')) {
		element.addEventListener("click", () => {
			const requirementId = element.getAttribute("data-requirement-id");

			if (!requirementId) {
				return;
			}

			handleRemoveRequirement(requirementId);
		});
	}

	for (const element of document.querySelectorAll('[data-action="delete-screening"]')) {
		element.addEventListener("click", () => {
			const screeningId = element.getAttribute("data-screening-id");

			if (!screeningId) {
				return;
			}

			void handleDeleteScreening(screeningId);
		});
	}
}

/** 统一更新提示状态，并立即刷新页面展示。 */
function setNotice(type, message) {
	state.notice = { type, message };
	renderApp();
}

/** 首次进入页面时加载项目配置和岗位列表。 */
async function loadInitialData() {
	try {
		state.initialLoading = true;
		renderApp();
		const [projectConfigPayload, jobsPayload] = await Promise.all([
			requestJson("/api/settings"),
			requestJson("/api/jobs")
		]);

		state.projectConfig = projectConfigPayload;
		state.jobs = jobsPayload.jobs;
		state.selectedJobId = resolveSelectedJobId(jobsPayload.jobs);
		state.jobDraft = createEmptyJobDraft();
		state.requirementInput = "";
		state.requirementWeightInput = "3";
		state.notice = null;

		if (state.selectedJobId) {
			await loadScreenings(state.selectedJobId);
		} else {
			state.screenings = [];
		}
	} catch (error) {
		const message =
			error instanceof Error ? error.message : "初始化数据加载失败。";
		state.notice = { type: "error", message };
		state.screenings = [];
	} finally {
		state.initialLoading = false;
		renderApp();
	}
}

/** 根据岗位编号加载历史筛选记录，用于结果区域回显。 */
async function loadScreenings(jobId) {
	try {
		const payload = await requestJson(`/api/jobs/${encodeURIComponent(jobId)}/results`);
		state.screenings = payload.screenings;
	} catch (error) {
		const message =
			error instanceof Error ? error.message : "筛选记录加载失败。";
		state.notice = { type: "error", message };
		state.screenings = [];
	}
}

/** 同步更新分数阈值输入状态，供保存前即时回显。 */
function handleThresholdInput(event) {
	if (!state.projectConfig) {
		return;
	}

	state.projectConfig.runtimeSettings.screeningScoreThreshold = Number(
		event.target.value
	);
}

/** 同步更新投递根目录输入状态，供保存前即时回显。 */
function handleResumeInboxDirectoryInput(event) {
	if (!state.projectConfig) {
		return;
	}

	state.projectConfig.runtimeSettings.resumeInboxDirectoryPath = event.target.value;
}

/** 保存自动归档阈值和投递根目录配置，供后续筛选流程直接读取。 */
async function handleSaveRuntimeSettings(event) {
	event.preventDefault();

	if (!state.projectConfig) {
		return;
	}

	try {
		state.settingsSaving = true;
		renderApp();
		const payload = await requestJson("/api/settings", {
			method: "PUT",
			headers: {
				"Content-Type": "application/json"
			},
			body: JSON.stringify(state.projectConfig.runtimeSettings)
		});
		state.projectConfig = payload;
		state.notice = { type: "success", message: "运行时配置已更新。" };
	} catch (error) {
		const message =
			error instanceof Error ? error.message : "更新投递根目录失败。";
		state.notice = { type: "error", message };
	} finally {
		state.settingsSaving = false;
		renderApp();
	}
}

/** 将岗位列表中的一项加载到编辑器，并切换为当前选中岗位。 */
function handleEditJob(job) {
	state.selectedJobId = job.id;
	state.jobDraft = {
		id: job.id,
		title: job.title,
		requirements: job.requirements.map((requirement) => ({
			id: requirement.id,
			text: requirement.text,
			weight: requirement.weight
		}))
	};
	renderApp();
	void loadScreenings(job.id).then(() => {
		renderApp();
	});
}

/** 重置岗位编辑器，便于开始录入新的岗位要求。 */
function handleResetJob() {
	state.jobDraft = createEmptyJobDraft();
	state.requirementInput = "";
	state.requirementWeightInput = "3";
	renderApp();
}

/** 同步岗位名称输入框内容到草稿状态。 */
function handleJobTitleInput(event) {
	state.jobDraft.title = event.target.value;
}

/** 同步岗位要求输入框内容到草稿状态。 */
function handleRequirementInput(event) {
	state.requirementInput = event.target.value;
}

/** 同步岗位权重选择值到草稿状态。 */
function handleRequirementWeightInput(event) {
	state.requirementWeightInput = event.target.value;
}

/** 把输入框中的岗位要求和权重作为独立条目加入当前岗位草稿。 */
function handleAddRequirement() {
	const trimmedRequirement = state.requirementInput.trim();
	const parsedWeight = Number(state.requirementWeightInput);

	if (!trimmedRequirement) {
		setNotice("error", "岗位要求不能为空。");
		return;
	}

	if (!Number.isInteger(parsedWeight) || parsedWeight < 1) {
		setNotice("error", "岗位职责权重必须是大于等于 1 的整数。");
		return;
	}

	state.jobDraft.requirements.push({
		id: crypto.randomUUID(),
		text: trimmedRequirement,
		weight: parsedWeight
	});
	state.requirementInput = "";
	state.requirementWeightInput = "3";
	renderApp();
}

/** 从岗位草稿中移除一条已经添加的岗位要求。 */
function handleRemoveRequirement(requirementId) {
	state.jobDraft.requirements = state.jobDraft.requirements.filter(
		(requirement) => requirement.id !== requirementId
	);
	renderApp();
}

/** 创建或更新岗位配置，并把最新结果同步回本地页面状态。 */
async function handleSaveJob(event) {
	event.preventDefault();

	try {
		const isEditing = Boolean(state.jobDraft.id);
		state.jobSaving = true;
		renderApp();
		const endpoint = state.jobDraft.id
			? `/api/jobs/${encodeURIComponent(state.jobDraft.id)}`
			: "/api/jobs";
		const method = state.jobDraft.id ? "PUT" : "POST";
		const payload = await requestJson(endpoint, {
			method,
			headers: {
				"Content-Type": "application/json"
			},
			body: JSON.stringify({
				title: state.jobDraft.title,
				requirements: state.jobDraft.requirements.map((requirement) => ({
					text: requirement.text,
					weight: requirement.weight
				}))
			})
		});

		state.jobs = [payload.job, ...state.jobs.filter((job) => job.id !== payload.job.id)];
		state.selectedJobId = payload.job.id;
		state.jobDraft = {
			id: payload.job.id,
			title: payload.job.title,
			requirements: payload.job.requirements.map((requirement) => ({
				id: requirement.id,
				text: requirement.text,
				weight: requirement.weight
			}))
		};
		state.notice = {
			type: "success",
			message: isEditing ? "岗位配置已更新。" : "岗位配置已创建。"
		};
		await loadScreenings(payload.job.id);
	} catch (error) {
		const message =
			error instanceof Error ? error.message : "保存岗位配置失败。";
		state.notice = { type: "error", message };
	} finally {
		state.jobSaving = false;
		renderApp();
	}
}

/** 删除当前正在编辑的岗位，并同步清空相关的历史结果。 */
async function handleDeleteJob() {
	if (!state.jobDraft.id) {
		return;
	}

	const confirmed = window.confirm(
		"删除岗位后，该岗位的历史筛选记录也会一并删除，是否继续？"
	);

	if (!confirmed) {
		return;
	}

	try {
		state.jobSaving = true;
		renderApp();
		const deletingJobId = state.jobDraft.id;
		await requestJson(`/api/jobs/${encodeURIComponent(deletingJobId)}`, {
			method: "DELETE"
		});

		state.jobs = state.jobs.filter((job) => job.id !== deletingJobId);
		state.jobDraft = createEmptyJobDraft();
		state.requirementInput = "";
		state.requirementWeightInput = "3";

		if (state.selectedJobId === deletingJobId) {
			state.selectedJobId = state.jobs[0]?.id ?? "";

			if (state.selectedJobId) {
				await loadScreenings(state.selectedJobId);
			} else {
				state.screenings = [];
			}
		}

		state.notice = { type: "success", message: "岗位配置已删除。" };
	} catch (error) {
		const message =
			error instanceof Error ? error.message : "删除岗位配置失败。";
		state.notice = { type: "error", message };
	} finally {
		state.jobSaving = false;
		renderApp();
	}
}

/** 切换筛选岗位，并刷新当前岗位下的历史筛选结果。 */
function handleSelectedJobInput(event) {
	state.selectedJobId = event.target.value;
	renderApp();

	if (!state.selectedJobId) {
		state.screenings = [];
		renderApp();
		return;
	}

	void loadScreenings(state.selectedJobId).then(() => {
		renderApp();
	});
}

/** 记录当前选择的 PDF 文件列表，供提交筛选时统一上传。 */
function handleScreeningFilesInput(event) {
	state.screeningFiles = Array.from(event.target.files ?? []);
	renderApp();
}

/** 提交多份 PDF 简历并刷新当前岗位下的最新筛选结果。 */
async function handleSubmitScreening(event) {
	event.preventDefault();

	if (!state.selectedJobId) {
		setNotice("error", "请先选择岗位。");
		return;
	}

	try {
		state.screeningRunning = true;
		renderApp();
		const formData = new FormData();
		formData.append("jobId", state.selectedJobId);

		for (const file of state.screeningFiles) {
			formData.append("files", file);
		}

		const payload = await requestJson("/api/screen", {
			method: "POST",
			body: formData
		});

		state.screenings = [...payload.screenings, ...state.screenings];
		state.screeningFiles = [];
		state.notice = {
			type: "success",
			message: buildScreeningNotice(payload)
		};
	} catch (error) {
		const message =
			error instanceof Error ? error.message : "简历筛选执行失败。";
		state.notice = { type: "error", message };
	} finally {
		state.screeningRunning = false;
		renderApp();
	}
}

/** 删除单条筛选结果，并同步刷新本地列表状态。 */
async function handleDeleteScreening(screeningId) {
	if (!state.selectedJobId) {
		setNotice("error", "当前没有选中的岗位。");
		return;
	}

	const confirmed = window.confirm(
		"删除后该条筛选结果、原始 PDF 以及自动归档文件都会移除，是否继续？"
	);

	if (!confirmed) {
		return;
	}

	try {
		state.deletingScreeningId = screeningId;
		renderApp();
		await requestJson(
			`/api/jobs/${encodeURIComponent(state.selectedJobId)}/results/${encodeURIComponent(screeningId)}`,
			{
				method: "DELETE"
			}
		);
		state.screenings = state.screenings.filter(
			(screening) => screening.id !== screeningId
		);
		state.notice = { type: "success", message: "筛选结果已删除。" };
	} catch (error) {
		const message =
			error instanceof Error ? error.message : "删除筛选结果失败。";
		state.notice = { type: "error", message };
	} finally {
		state.deletingScreeningId = "";
		renderApp();
	}
}

renderApp();
void loadInitialData();
