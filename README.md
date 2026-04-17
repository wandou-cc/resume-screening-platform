# 简历筛选平台

一个本地运行的简历筛选工具。你可以在网页里维护岗位要求、批量上传 PDF 简历，并基于 `.env` 中的模型配置完成筛选。分数严格大于阈值的简历会自动复制到高分归档目录；重复上传会按同岗位下的文件名去重。除此之外，服务端会在你点击“开始筛选”且本次没有上传文件时，顺手检查该岗位的简历投递目录并处理新放入的 PDF。

## 当前行为

- 模型配置不再保存在浏览器，也不再写入 `data/store.json`
- 模型配置统一从 `.env` 读取
- 高分归档目录写在 [project.config.ts](/Users/cc/github/简历筛选/project.config.ts)
- 自动归档分数阈值可以在网页中修改，并保存在项目本地文件中
- 每条岗位职责都支持单独设置权重
- 最终得分由后端按职责权重统一计算，不再直接使用模型返回分数
- 简历投递根目录可以在网页里修改，并保存在项目本地文件中
- 每个岗位使用一个独立投递子目录：`<简历投递根目录>/<岗位名称目录名>/`
- 如果本次上传了文件，只处理上传文件，不检查 inbox
- 如果本次没有上传文件，才检查当前岗位 inbox 目录
- 目录扫描和网页上传都按同岗位下的文件名去重
- 会维护一份已处理文件名清单，避免目录中的同名文件被重复处理
- 同岗位下重复上传同名 PDF 时，会直接跳过，不重复筛选
- 分数严格大于阈值时，会把原始 PDF 复制到高分归档目录下的岗位子目录中

## 项目配置

模型配置写在 `.env`：

```bash
OPENAI_BASE_URL=https://your-openai-compatible-endpoint/v1
OPENAI_API_KEY=sk-your-api-key
OPENAI_MODEL=gpt-4.1
```

高分归档目录写在 [project.config.ts](/Users/cc/github/简历筛选/project.config.ts)：

```ts
import type { ProjectConfig } from "./lib/types";

const projectConfig: ProjectConfig = {
  qualifiedResumeDirectoryPath: "data/qualified"
};

export default projectConfig;
```

字段说明：

- `OPENAI_BASE_URL`：OpenAI 兼容接口地址
- `OPENAI_API_KEY`：模型调用密钥
- `OPENAI_MODEL`：模型名称
- `qualifiedResumeDirectoryPath`：高分简历归档根目录，支持相对项目根目录填写

运行时配置说明：

- `screeningScoreThreshold`：自动归档阈值，只有分数严格大于该值才会归档
- `resumeInboxDirectoryPath`：简历投递根目录
- 这两个字段都由网页保存到 `data/store.json`

岗位职责权重说明：

- 每条岗位要求都包含 `text` 和 `weight`
- 页面默认提供固定档位：
  `低权重 = 1`
  `中权重 = 3`
  `高权重 = 5`
- 当前评分规则：
  `fit = 1`
  `partial = 0.5`
  `unfit = 0`
- 最终分数按权重归一化到 0 到 100

## 筛选流程

1. 在页面中创建岗位模板
2. 在页面配置简历投递根目录
3. 把 PDF 放入对应岗位目录：`<简历投递根目录>/<岗位名称目录名>/`
4. 在网页里选择该岗位并点击“开始筛选”
5. 如果本次上传了文件，服务端只处理本次上传文件
6. 如果本次没有上传文件，服务端才会检查该岗位目录中的新 PDF
7. 系统会先过滤已处理文件名和已入库同名文件
8. 新文件会按最多 5 个并发执行筛选
9. 模型只负责返回每条岗位职责的 `fit | partial | unfit` 判断和原因
10. 模型还会从简历原文中提取姓名和手机号；没有明确内容时返回空字符串
11. 后端按岗位职责权重统一计算最终分数与结论
12. 每处理完成一份简历，就立即写入 `data/store.json`
13. 每处理完成一份简历，就立即重建该岗位的 `xlsx` 汇总表
14. 分数严格大于阈值的简历会复制到 `qualifiedResumeDirectoryPath/<jobId>/`

## 本地数据

- [data/store.json](/Users/cc/github/简历筛选/data/store.json)：运行时配置、已处理文件名清单、岗位模板和筛选结果
- [data/uploads](/Users/cc/github/简历筛选/data/uploads)：所有已处理的原始 PDF
- `data/exports/<岗位名称目录名>.xlsx`：每个岗位一份候选人汇总表
- `data/inbox/<岗位名称目录名>/`：默认简历投递目录
- `data/qualified/<jobId>/`：自动归档的高分简历目录

`store.json` 里额外保存以下运行时数据：

- `runtimeSettings.resumeInboxDirectoryPath`：当前简历投递根目录
- `processedInboxFiles`：目录扫描已经处理过的文件名清单
- `screenings[].archivedFileName`：该条结果是否已经自动归档
- `screenings[].candidateName`：从简历中提取出的姓名
- `screenings[].phoneNumber`：从简历中提取出的手机号

岗位名称目录名说明：

- 默认使用岗位名称
- 会把文件系统非法字符替换为 `_`
- 如果两个岗位名称清理后会落到同一目录，系统会阻止保存

## 目录结构

```text
lib/
  openai.ts                            模型调用与提示词
  pdf.ts                               PDF 文本提取
  project-config.ts                    项目配置读取与路径解析
  resume-inbox-paths.ts                简历投递目录路径规则
  resume-inbox-processor.ts            人工审核时触发的目录处理逻辑
  screening-service.ts                 共享筛选服务
  store.ts                             本地文件存储
  types.ts                             类型与校验
public/
  index.html                           静态页面入口
  app.js                               原生浏览器脚本
  styles.css                           页面样式
server/
  server.ts                            Node HTTP 服务入口
project.config.ts                      项目固定配置
```

## 本地运行

```bash
pnpm install
pnpm dev
```

当前版本是纯 Node HTTP 服务加静态 HTML 页面。`pnpm dev` 会先把服务端 TypeScript 编译到 `dist/`，再启动本地服务；前端页面直接由 `public/index.html` 和 `public/app.js` 提供。

Windows 说明：

- 当前实现不依赖任何额外的前端构建框架原生绑定
- `win32` 下直接运行 `pnpm install`、`pnpm dev` 即可
- 建议使用 Node 20 或更高版本

默认访问地址：

```text
http://localhost:3000
```

## API 概览

### `GET /api/settings`

返回当前模型配置展示信息、自动归档阈值、归档目录和简历投递根目录，不返回 API Key 明文。

### `PUT /api/settings`

更新自动归档分数阈值和简历投递根目录。

请求体：

```json
{
  "resumeInboxDirectoryPath": "data/inbox",
  "screeningScoreThreshold": 70
}
```

### `GET /api/jobs`

返回全部岗位模板。

### `POST /api/jobs`

创建岗位模板。

请求体：

```json
{
  "title": "前端开发工程师",
  "requirements": [
    {
      "text": "3 年以上前端开发经验",
      "weight": 3
    },
    {
      "text": "有 AI 相关开发经验",
      "weight": 5
    }
  ]
}
```

### `PUT /api/jobs/:jobId`

更新岗位模板，岗位要求会整体替换。

### `DELETE /api/jobs/:jobId`

删除岗位模板及其筛选记录。

### `GET /api/jobs/:jobId/results`

返回指定岗位的历史筛选结果。

### `DELETE /api/jobs/:jobId/results/:screeningId`

删除单条筛选结果，并同步尝试删除原始 PDF 与已归档 PDF。

### `POST /api/screen`

执行简历筛选，使用 `multipart/form-data` 上传：

- `jobId`：岗位 ID
- `files`：一个或多个 PDF 文件

返回：

- `screenings`：本次真正完成筛选的结果列表
- `skippedFileNames`：因文件名重复而被跳过的文件名列表

处理规则：

- 当 `files` 非空时，只处理上传文件
- 当 `files` 为空时，才处理当前岗位对应的 inbox 目录

## 约束

- 只接受 PDF 文件
- 服务端网页上传和目录检查都按最多 5 个并发处理
- 每次新增或删除筛选结果后，都会同步更新对应岗位的 `xlsx` 导出文件
- 模型温度固定为 `0`
- 模型必须只返回 JSON
- 简历中未明确体现的信息，不允许猜测
- 去重规则按同岗位下的文件名执行

## 常用脚本

```bash
pnpm dev
pnpm build
pnpm start
pnpm typecheck
pnpm lint
```
