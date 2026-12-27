# 在 SQLite 内以 FTS5 与 sqlite-vec 实现混合 RAG 检索

跨书库 AI 问答采用 SQLite 原生混合检索——将 SQLite FTS5 全文关键词检索与 `sqlite-vec` 扩展向量相似度检索结果融合（RRF），配合独立可配置的 OpenAI 兼容 Embedding 模型，使全部索引数据留在单一 SQLite 数据库中。我们同时通过 `uv` 锁定项目运行环境为 Python 3.12（已验证本机 macOS 系统 Python 3.14 的 `sqlite3` 编译禁用了 `enable_load_extension`，而 `uv` 管理的 Python 3.12 原生支持扩展加载）。这样既保证了中英文跨语种与语义召回效果，又维持了单一数据库架构与无额外后台服务的低运维成本。

## Considered Options

- **纯 SQLite FTS5 + LLM 查询改写**：零 Embedding 成本，但在中文提问检索英文或文言文学术段落时召回率明显不足。
- **外部独立向量库（Qdrant / Chroma）**：适合千万级以上文档扩展，但引入多进程运维、双写一致性以及数据导出/导入同步难题。

## Consequences

- 后端环境必须在 `pyproject.toml` 和 `.python-version` 中明确要求支持 `enable_load_extension` 的 Python 3.12+ 运行时，并在容器镜像中保持一致。
- 每次向量查询与 FTS5 查询都需结合用户的空间可见性范围与所选检索边界（单条目/书源/书架/全库）进行过滤。
