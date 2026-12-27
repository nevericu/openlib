# SmartLibrary — 多用户双语智能书库

一个支持多用户（公共书库 + 个人空间）、线上与线下文献统一收录、英/文言文自动白话对照翻译、SQLite 原生混合 RAG 问答与归档迁移的智能书库系统。

> 领域语言定义见 [GLOSSARY.md](./GLOSSARY.md)，核心架构权衡记录见 [`docs/adr/`](./docs/adr/)。

## 核心特性

- **四层领域模型与多用户混合空间**：支持多级树形**书架（Shelf）** → **书源（Source）** → **条目（Entry）** → **内容块（Block）**，区分**公共书库**（管理员维护，正文与译文缓存全站共享）与**个人空间**（私有书源、阅读进度、划线批注、收藏、标签、个人译文覆盖与 AI 对话严格隔离）。
- **线上书源与双模式同步**：
  - 内置斯坦福哲学百科全书（SEP）、Read the Docs / Sphinx、MkDocs / Docusaurus 与通用 Readability 适配器，支持按需回退 Playwright 无头浏览器。
  - 添加书源先建目录索引，支持 **全量更新**（ETag / Last-Modified + 块级内容哈希 + 后台定时/手动同步）与 **按需更新**（打开条目时若未抓取或超过 TTL 动态拉取，仅重译变更块）。
  - 站内交叉引用链接自动重写为书库内部跳转；正文图片本地化存入 `data/blobs/`；源站 404 页面自动转为**下线归档**只读副本，保留全部批注。
- **线下文档与压缩包**：支持电子文本型 PDF（优先按内置 TOC 目录大纲拆分章节，并保留原 PDF 随时预览；无文本层扫描版给出明确提示）、Markdown、TXT 以及 `.zip` / `.tar.gz` 递归目录压缩包，支持增量重新上传覆盖并保留未变内容块的译文缓存与批注。
- **英/文言文自动白话对照阅读器**：
  - 统一 OpenAI 兼容 LLM API（支持为翻译 / 问答摘要 / Embedding 独立配置模型，管理员设默认、用户可个人覆盖）。
  - 块级语种检测（英文 / 文言文 / 现代汉语），打开条目自动流式翻译并持久缓存，支持书源级翻译风格、术语表自动注入、单块重译与人工修订。
  - 四视图一键切换：**左右并排逐块对齐 / 上下交错 / 纯原文 / 纯译文**，原样保真代码块、LaTeX 公式与本地化图片；支持原文侧与译文侧多色划词批注与智能重锚（失锚转为**悬空批注**不丢笔记）。
- **SQLite 原生混合 RAG 问答与自动摘要**：单一 SQLite（WAL 模式）内置 FTS5（中英双语分词）+ `sqlite-vec` 向量相似度 RRF 混合检索，支持限定单条目 / 书源 / 书架 / 全可见库范围问答并附可点击跳转的内容块级引用。
- **数据导入导出**：支持可还原 **归档包（`.zip`）**（剥离可再生向量索引并在导入后后台重建，冲突可选跳过/覆盖/保留副本）与 **双语 Markdown** 导出。

## 快速启动（本地单命令运行）

前置环境：Python 3.12（`uv` 管理）+ Node.js 22（`pnpm`）。

```bash
# 1. 安装依赖（已锁定 Python 3.12 以支持 sqlite-vec 扩展加载）
uv sync --extra dev --python 3.12
pnpm --dir frontend install

# 2. 构建前端并启动一体化服务（访问 http://127.0.0.1:8000）
chmod +x run.sh
./run.sh
```

开发模式热重载：
```bash
# 终端 1：后端
uv run uvicorn backend.main:app --reload --port 8000

# 终端 2：前端（Vite 代理 /api 到 8000）
pnpm --dir frontend dev
```

如需抓取纯客户端 JS 动态渲染页面，可按需安装可选 Playwright 依赖：
```bash
uv sync --extra playwright
uv run playwright install chromium
```

## Docker Compose 部署

```bash
docker compose up -d --build
```
访问 `http://localhost:8000`，首次注册的账号将自动成为系统管理员。数据持久化存储在 `./data/smartlibrary.db` 与 `./data/blobs/`。

## 运行自动化测试

```bash
uv run pytest -v
```
