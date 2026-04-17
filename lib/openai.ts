import OpenAI from "openai";
import {
	screeningModelResultSchema,
	type JobProfile,
	type ScreeningModelResult,
	type SettingsConfig
} from "./types";

const resumeTextLimit = 18_000;

/** 将岗位要求整理为稳定的编号文本，便于模型逐条比对。 */
function formatRequirements(job: JobProfile): string {
	return job.requirements
		.map(
			(requirement, index) =>
				`${index + 1}. [权重 ${requirement.weight}] ${requirement.text}`
		)
		.join("\n");
}

/** 截断简历文本，避免上传超长正文导致模型上下文溢出。 */
function truncateResumeText(resumeText: string): string {
	if (resumeText.length <= resumeTextLimit) {
		return resumeText;
	}

	return `${resumeText.slice(0, resumeTextLimit)}\n\n[内容因长度限制已截断]`;
}

/** 调用 OpenAI 兼容接口，对单份简历执行岗位匹配分析。 */
export async function screenResumeWithModel(
	settings: SettingsConfig,
	job: JobProfile,
	resumeText: string
): Promise<ScreeningModelResult> {
	const client = new OpenAI({
		apiKey: settings.apiKey,
		baseURL: settings.baseUrl
	});

	const completion = await client.chat.completions.create({
		model: settings.model,
		temperature: 0,
		messages: [
			{
				role: "system",
				content:
					"你是严谨的招聘筛选助手。你只能根据岗位要求和简历原文判断，不得猜测简历未出现的信息。你只能输出 JSON，不要输出 Markdown。"
			},
			{
				role: "user",
				content: [
					`岗位名称：${job.title}`,
					"",
					"岗位要求：",
					formatRequirements(job),
					"",
					"请审查下面的简历，并仅返回以下 JSON 结构：",
					"{",
					'  "candidateName": "姓名，没有明确姓名时返回空字符串",',
					'  "phoneNumber": "手机号，没有明确手机号时返回空字符串",',
					'  "summary": "一句话总评",',
					'  "requirementAssessments": [',
					"    {",
					'      "requirementIndex": 1,',
					'      "verdict": "fit | partial | unfit",',
					'      "reason": "该条要求的判断依据"',
					"    }",
					"  ]",
					"}",
					"",
					"规则：",
					"1. 必须逐条比对岗位要求，requirementAssessments 中每一条岗位要求都要出现且只出现一次。",
					"2. requirementIndex 必须与岗位要求中的编号一致，从 1 开始递增。",
					"3. verdict 只能是 fit、partial、unfit 三种之一。",
					"4. 简历没有体现的内容，reason 中必须明确说明“未体现”。",
					"5. reason 必须具体，不要写空泛评价。",
					"6. partial 表示部分满足、证据不完整或仅满足了一部分要求。",
					"7. candidateName 只能填写简历中明确出现的候选人姓名，不得猜测，不明确时返回空字符串。",
					"8. phoneNumber 只能填写简历中明确出现的手机号，保留原文里的数字或分隔符，不明确时返回空字符串。",
					"",
					"简历原文：",
					truncateResumeText(resumeText)
				].join("\n")
			}
		]
	});

	const rawContent = completion.choices[0]?.message?.content;

	if (!rawContent) {
		throw new Error("模型未返回可解析的内容。");
	}

	const parsedResult = JSON.parse(rawContent) as unknown;
	return screeningModelResultSchema.parse(parsedResult);
}
