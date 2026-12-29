<p align="center">
  <img src="./docs/assets/openlib-icon.svg" width="96" height="96" alt="OpenLib Logo" />
</p>

<h1 align="center">OpenLib</h1>

<p align="center">
  <strong>多用户双语智能书库</strong> · 线上线下文献统一收录 · 英/文言文自动白话对照 · 划词速查与联网查证 · SQLite 原生混合 RAG
</p>

<p align="center">
  <a href="#界面预览">界面预览</a> ·
  <a href="#核心特性">核心特性</a> ·
  <a href="./docs/guide/README.md">使用指南</a> ·
  <a href="#快速启动本地运行">快速启动</a> ·
  <a href="#docker-部署">Docker 部署</a> ·
  <a href="./GLOSSARY.md">领域术语</a>
</p>

---

**OpenLib** 是一个可自托管的多用户智能书库与沉浸式双语阅读系统，支持**公共书库**与**个人空间**隔离、线上技术/学术站点与线下文档统一收录、英/文言文自动白话对照翻译、**划词速查**与模型无关**联网查证**、SQLite 原生混合 RAG 问答、离线归档迁移，以及应用内嵌图文使用指南。

> 完整图文手册见 [`docs/guide/`](./docs/guide/README.md)（应用内侧边栏「使用指南」也可离线查阅），领域语言定义见 [GLOSSARY.md](./GLOSSARY.md)，核心架构权衡记录见 [`docs/adr/`](./docs/adr/)。

## 界面预览

![OpenLib 暖纸护眼主题下的双语逐句对照阅读器与划词批注](./docs/assets/screenshots/reader-bilingual.png)

| 书库首页与多级树形书架 | 深色主题 · 文言文白话对照与划词速查 |
| --- | --- |
| ![书库首页](./docs/assets/screenshots/library-overview.png) | ![深色模式与划词速查](./docs/assets/screenshots/reader-classical-dark.png) |

| 跨书库 AI 知识问答（附内容块级引用） | 应用内嵌使用指南与一键导入示例书源 |
| --- | --- |
| ![AI 知识问答](./docs/assets/screenshots/rag-chat.png) | ![内置使用指南](./docs/assets/screenshots/guide-inapp.png) |

## 核心特性

- **四层领域模型与多用户混合空间**：支持多级树形 **书架（Shelf）** → **书源（Source）** → **条目（Entry）** → **内容块（Block）**，区分**公共书库**（管理员维护，正文与译文缓存全站共享）与**个人空间**（私有书源、阅读进度、划线批注、收藏、标签、个人译文覆盖与 AI 对话严格隔离）。
- **线上书源与双模式同步**：
  - 内置斯坦福哲学百科全书（SEP）、Read the Docs / Sphinx、MkDocs / Material、Docusaurus / VitePress 与通用 Readability 适配器，支持按需回退 Playwright 无头浏览器。
  - 添加书源先建目录索引，支持 **全量更新**（ETag / Last-Modified + 块级内容哈希 + 后台定时/手动同步）与 **按需更新**（打开条目时若未抓取或超过 TTL 动态拉取，仅重译变更块）。
  - 站内交叉引用链接自动重写为书库内部跳转；正文图片本地化存入 `data/blobs/`；源站 404 页面自动转为**下线归档**只读副本，完整保留全部批注。
- **线下文档与压缩包**：支持电子文本型 PDF（优先按内置 TOC 目录大纲拆分章节，并保留原 PDF 随时预览；无文本层扫描版给出明确提示）、Markdown、TXT 以及 `.zip` / `.tar.gz` 递归目录压缩包，支持增量重新上传覆盖并保留未变内容块的译文缓存与批注。
- **英 / 文言文沉浸式双语对照阅读器**：
  - 统一 OpenAI 兼容 LLM API（支持为翻译 / 问答摘要 / Embedding 独立配置模型，管理员设默认、用户可个人覆盖）。
  - 块级语种检测（英文 / 文言文 / 现代汉语），支持**后台持久化流式翻译**（切换页面或刷新不中断，支持暂停/取消并自动跳过未变更内容块）、书源级翻译风格、**术语表**自动注入、单块重译、人工修订与**个人译文覆盖**。
  - 支持 **逐句 / 逐段 / 原文 / 译文** 四种阅读模式，桌面端提供左右对照与上下交错布局、移动端额外提供上下分屏同步滚动对照；原样保真代码块、LaTeX 公式、表格与本地化图片；支持原文侧与译文侧多色划词**批注**与智能重锚（失锚转为**悬空批注**不丢笔记）。
  - 内置 **简白 / 暖纸护眼（Sepia） / 深色** 三种主题，支持字号、行距、衬线/无衬线字体、正文宽度与侧边栏状态偏好并同步至账号。
- **划词速查与模型无关联网查证**：
  - 阅读时划选词句即可呼出**划词速查（Quick Lookup）**，融合语境精译/百科解读、书源**术语表**匹配、书库互文跳转与服务端**联网查证**（内置免 Key 的 Wikipedia + DuckDuckGo，并可扩展 Tavily / Brave / Serper / 自建 SearXNG）。
  - 遵循空间隐私策略：**公共书库**默认按需自动联网补查，**个人空间**私有书源默认离线、仅手动触发时联网；速查与问答结果均可一键存为**批注**、加入**术语表**或转入右侧问答继续追问。
- **SQLite 原生混合 RAG 问答与自动摘要**：单一 SQLite（WAL 模式）内置 FTS5（中英双语分词）+ `sqlite-vec` 向量相似度 RRF 混合检索，支持限定单条目 / 书源 / 书架 / 全可见库范围问答并附可点击跳转的内容块级引用与条目自动摘要。
- **数据导入导出与内置使用指南**：
  - 支持可还原**归档包（`.zip`）**（剥离可再生向量索引并在导入后后台重建，冲突可选跳过/覆盖/保留副本）与 **双语 Markdown** 导出。
  - 应用内建「使用指南」离线图文帮助中心，并支持**一键将《OpenLib 使用指南》导入为示例书源**，新用户零门槛即可体验目录浏览、混合检索、划词批注与 RAG 问答。

## 使用指南

完整的图文操作说明保存在 [`docs/guide/`](./docs/guide/README.md)，同时内置在 OpenLib Web 端侧边栏的「**使用指南**」页面中（离线自托管环境也可直接查阅）：

- [01 · 快速上手](./docs/guide/01-quickstart.md) — 四层内容模型、双空间权限与 3 分钟入门
- [02 · 添加书源与内容同步](./docs/guide/02-sources-and-sync.md) — 线上适配器、全量/按需同步与 PDF / 压缩包上传
- [03 · 双语阅读、翻译与批注](./docs/guide/03-bilingual-reader.md) — 四种阅读模式、后台流式翻译、划词速查与批注保护
- [04 · 混合检索与 AI 知识问答](./docs/guide/04-search-and-rag.md) — FTS5 + `sqlite-vec` 检索、范围 RAG 问答与自动摘要
- [05 · 模型配置、备份迁移与多用户管理](./docs/guide/05-settings-and-transfer.md) — 三角色模型、联网源配置、归档包与成员管理
- [06 · 常见问题与排障](./docs/guide/06-faq.md) — 高频问题与部署排障解答

## 快速启动（本地运行）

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

## Docker 部署

### 本地构建运行

```bash
docker compose up -d --build
```

### 生产环境使用预构建镜像（GHCR）

项目已配置 GitHub Actions 自动构建并推送镜像至 `ghcr.io/nevericu/openlib:latest`，可直接使用 [`docker-compose.prod.yml`](./docker-compose.prod.yml) 部署：

```bash
docker compose -f docker-compose.prod.yml pull
docker compose -f docker-compose.prod.yml up -d
```

访问 `http://localhost:8000`（生产环境建议置于 HTTPS 反向代理后并将 `SMARTLIBRARY_COOKIE_SECURE=1`），首次注册的账号将自动成为系统管理员。数据持久化存储在 `./data/smartlibrary.db` 与 `./data/blobs/`。

### 常用环境变量

> 为保持对已有数据与部署配置的向后兼容，环境变量与数据文件沿用 `SMARTLIBRARY_*` / `smartlibrary.db` 命名。

| 变量名 | 默认值 | 说明 |
| --- | --- | --- |
| `SMARTLIBRARY_DATA_DIR` | `./data` | 数据根目录（存放数据库、本地化图片与 JWT 密钥） |
| `SMARTLIBRARY_DB_PATH` | `<DATA_DIR>/smartlibrary.db` | SQLite 数据库文件路径 |
| `SMARTLIBRARY_BLOBS_DIR` | `<DATA_DIR>/blobs` | 本地化正文图片与原始 PDF 存储目录 |
| `SMARTLIBRARY_COOKIE_SECURE` | `0` | 设为 `1` 启用 HTTPS `Secure` Cookie（生产反向代理推荐） |
| `SMARTLIBRARY_JWT_EXPIRE_HOURS` | `168` | 登录会话有效期（小时） |
| `SMARTLIBRARY_CRAWLER_CONCURRENCY` | `3` | 线上书源抓取并发度 |

## 目录结构

```text
.
├── backend/                  # FastAPI 后端、SQLite/FTS5/sqlite-vec、爬虫、翻译/RAG 与指南服务
├── frontend/                 # React 19 + TypeScript + Tailwind CSS v4 + Vite 前端应用
│   └── public/               # OpenLib SVG 图标、Favicon 与 PWA Manifest
├── docs/
│   ├── guide/                # 官方图文使用指南（同时驱动应用内帮助页与内置示例书源）
│   ├── adr/                  # 架构决策记录（ADR）
│   └── assets/
│       └── screenshots/      # 真实系统界面截图资产
├── tests/                    # Pytest 端到端与服务层自动化测试
├── docker-compose.yml        # 本地构建用 Docker Compose 配置
└── docker-compose.prod.yml   # 生产环境 GHCR 镜像部署配置
```

## 运行自动化测试

```bash
pnpm --dir frontend build
uv run pytest -v
```
