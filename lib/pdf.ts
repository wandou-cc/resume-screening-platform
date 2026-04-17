import { existsSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";

type PdfParseInstance = {
	getText(): Promise<{
		text: string;
	}>;
	destroy(): Promise<void>;
};

type PdfParseConstructor = {
	new (params: {
		data: Buffer;
	}): PdfParseInstance;
	setWorker(workerUrl: string): void;
};

let hasConfiguredPdfWorker = false;
let cachedPdfParseModule: { PDFParse: PdfParseConstructor } | null = null;
const nodeRequire = createRequire(__filename);

/** 通过 Node 原生 require 懒加载 pdf-parse，避免运行时装载阶段被中间工具错误改写。 */
function getPdfParseModule(): { PDFParse: PdfParseConstructor } {
	if (cachedPdfParseModule) {
		return cachedPdfParseModule;
	}

	const pdfParseModule = nodeRequire("pdf-parse") as {
		PDFParse?: PdfParseConstructor;
	};

	if (!pdfParseModule.PDFParse) {
		throw new Error("pdf-parse 模块加载失败，未找到 PDFParse 导出。");
	}

	cachedPdfParseModule = {
		PDFParse: pdfParseModule.PDFParse
	};
	return cachedPdfParseModule;
}

/** 解析 pdf-parse 依赖里的 pdfjs worker 文件路径，避免 worker 地址落到错误的构建输出目录。 */
function getPdfWorkerUrl(): string {
	const pdfParseModulePath = path.join(process.cwd(), "node_modules", "pdf-parse");
	const pdfParseRealPath = realpathSync(pdfParseModulePath);
	const workerFilePath = path.resolve(
		pdfParseRealPath,
		"..",
		"pdfjs-dist",
		"legacy",
		"build",
		"pdf.worker.mjs"
	);

	if (!existsSync(workerFilePath)) {
		throw new Error(`未找到 pdfjs worker 文件：${workerFilePath}`);
	}

	return pathToFileURL(workerFilePath).href;
}

/** 在 Node 运行时显式注入 pdfjs worker 文件地址，避免 fake worker 解析失败。 */
function ensurePdfWorkerConfigured(): void {
	if (hasConfiguredPdfWorker) {
		return;
	}

	const { PDFParse } = getPdfParseModule();
	PDFParse.setWorker(getPdfWorkerUrl());
	hasConfiguredPdfWorker = true;
}

/** 从 PDF 二进制内容中提取文本，并压缩无意义空白。 */
export async function extractPdfText(buffer: Buffer): Promise<string> {
	ensurePdfWorkerConfigured();
	const { PDFParse } = getPdfParseModule();
	const parser = new PDFParse({ data: buffer });
	const parsed = await parser.getText();
	await parser.destroy();
	const normalizedText = parsed.text
		.replace(/[ \t]+\n/g, "\n")
		.replace(/\n{3,}/g, "\n\n")
		.trim();

	if (!normalizedText) {
		throw new Error("PDF 中未提取到可用文本。");
	}

	return normalizedText;
}
