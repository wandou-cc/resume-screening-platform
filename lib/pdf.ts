import { createRequire } from "node:module";

type PdfParseResult = {
	text: string;
};

type PdfParseFunction = (buffer: Buffer) => Promise<PdfParseResult>;

let cachedPdfParse: PdfParseFunction | null = null;
const nodeRequire = createRequire(__filename);

/** 懒加载旧版 pdf-parse 函数导出，输入 PDF 二进制，输出解析结果。 */
function getPdfParse(): PdfParseFunction {
	if (cachedPdfParse) {
		return cachedPdfParse;
	}

	const pdfParse = nodeRequire("pdf-parse") as unknown;

	if (typeof pdfParse !== "function") {
		throw new Error("pdf-parse 模块加载失败，未找到函数导出。");
	}

	cachedPdfParse = pdfParse as PdfParseFunction;
	return cachedPdfParse;
}

/** 从 PDF 二进制内容中提取文本，并压缩无意义空白。 */
export async function extractPdfText(buffer: Buffer): Promise<string> {
	const parsed = await getPdfParse()(buffer);
	const normalizedText = parsed.text
		.replace(/[ \t]+\n/g, "\n")
		.replace(/\n{3,}/g, "\n\n")
		.trim();

	if (!normalizedText) {
		throw new Error("PDF 中未提取到可用文本。");
	}

	return normalizedText;
}
