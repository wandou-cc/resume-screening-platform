import { z } from "zod";

export const settingsConfigSchema = z.object({
	baseUrl: z.string().trim(),
	apiKey: z.string().trim(),
	model: z.string().trim()
});

export const projectConfigSchema = z.object({
	qualifiedResumeDirectoryPath: z.string().trim().min(1)
});

export const runtimeSettingsSchema = z.object({
	resumeInboxDirectoryPath: z.string().trim().min(1, "请输入简历投递根目录"),
	screeningScoreThreshold: z.number().int().min(0).max(100)
});

export const jobRequirementPayloadSchema = z.object({
	text: z.string().trim().min(1, "岗位要求不能为空"),
	weight: z.number().int().min(1, "岗位职责权重至少为 1")
});

export const jobPayloadSchema = z.object({
	title: z.string().trim().min(1, "请输入岗位名称"),
	requirements: z
		.array(jobRequirementPayloadSchema)
		.min(1, "至少添加一条岗位要求")
});

export const screeningVerdictSchema = z.enum(["fit", "partial", "unfit"]);

export const requirementAssessmentSchema = z.object({
	requirementIndex: z.number().int().min(1),
	verdict: screeningVerdictSchema,
	reason: z.string().trim().min(1)
});

export const screeningModelResultSchema = z.object({
	candidateName: z.string().trim(),
	phoneNumber: z.string().trim(),
	summary: z.string().trim().min(1),
	requirementAssessments: z.array(requirementAssessmentSchema)
});

export type SettingsConfig = z.infer<typeof settingsConfigSchema>;

export type ProjectConfig = z.infer<typeof projectConfigSchema>;

export type RuntimeSettings = z.infer<typeof runtimeSettingsSchema>;

export type ProjectConfigView = {
	settings: SettingsConfig;
	apiKeyConfigured: boolean;
	qualifiedResumeDirectoryPath: string;
	runtimeSettings: RuntimeSettings;
};

export type JobRequirement = {
	id: string;
	text: string;
	weight: number;
};

export type JobProfile = {
	id: string;
	title: string;
	requirements: JobRequirement[];
	createdAt: string;
	updatedAt: string;
};

export type ScreeningVerdict = z.infer<typeof screeningVerdictSchema>;

export type ScreeningModelResult = z.infer<typeof screeningModelResultSchema>;

export type ScreeningRecord = {
	id: string;
	jobId: string;
	fileName: string;
	storedFileName: string;
	archivedFileName: string | null;
	candidateName: string;
	phoneNumber: string;
	createdAt: string;
	score: number;
	overallVerdict: ScreeningVerdict;
	summary: string;
	fitReasons: string[];
	unfitReasons: string[];
};

export type ProcessedInboxFileRecord = {
	jobId: string;
	fileName: string;
	processedAt: string;
};

export type StoreData = {
	runtimeSettings: RuntimeSettings;
	processedInboxFiles: ProcessedInboxFileRecord[];
	jobs: JobProfile[];
	screenings: ScreeningRecord[];
};
