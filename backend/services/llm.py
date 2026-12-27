from __future__ import annotations

import json
import sqlite3
from dataclasses import dataclass
from typing import Any, AsyncIterator

from openai import AsyncOpenAI

from backend.db.connection import get_system_setting


@dataclass
class ResolvedModelConfig:
    base_url: str
    api_key: str
    model: str

    @property
    def is_configured(self) -> bool:
        return bool(self.model and (self.api_key or self.base_url))


def _normalize_role_dict(raw: dict[str, Any] | None) -> dict[str, str]:
    raw = raw or {}
    return {
        "base_url": str(raw.get("base_url") or "").strip(),
        "api_key": str(raw.get("api_key") or "").strip(),
        "model": str(raw.get("model") or "").strip(),
    }


def resolve_model_config(
    conn: sqlite3.Connection,
    role: str,
    user_id: str | None = None,
) -> ResolvedModelConfig:
    sys_cfg = get_system_setting(conn, "llm_config", {}) or {}
    user_override: dict[str, Any] = {}
    if user_id:
        row = conn.execute(
            "SELECT llm_override_json FROM user_settings WHERE user_id = ?",
            (user_id,),
        ).fetchone()
        if row and row["llm_override_json"]:
            try:
                user_override = json.loads(row["llm_override_json"]) or {}
            except json.JSONDecodeError:
                user_override = {}

    def _merge(r: str) -> ResolvedModelConfig:
        base = _normalize_role_dict(sys_cfg.get(r))
        ov = _normalize_role_dict(user_override.get(r))
        return ResolvedModelConfig(
            base_url=ov["base_url"] or base["base_url"],
            api_key=ov["api_key"] or base["api_key"],
            model=ov["model"] or base["model"],
        )

    cfg = _merge(role)
    # Fallback translation <-> chat if one is configured and the other is blank
    if not cfg.is_configured and role == "translation":
        fallback = _merge("chat")
        if fallback.is_configured:
            return fallback
    if not cfg.is_configured and role == "chat":
        fallback = _merge("translation")
        if fallback.is_configured:
            return fallback
    return cfg


def _build_client(cfg: ResolvedModelConfig) -> AsyncOpenAI:
    if not cfg.is_configured:
        raise RuntimeError("尚未配置对应的 LLM / Embedding 模型，请前往「设置」页填写 OpenAI 兼容接口信息。")
    kwargs: dict[str, Any] = {
        "api_key": cfg.api_key or "ollama",
        "timeout": 90.0,
    }
    if cfg.base_url:
        kwargs["base_url"] = cfg.base_url.rstrip("/")
    return AsyncOpenAI(**kwargs)


async def chat_complete(
    cfg: ResolvedModelConfig,
    messages: list[dict[str, str]],
    temperature: float = 0.2,
    max_tokens: int | None = None,
) -> str:
    client = _build_client(cfg)
    kwargs: dict[str, Any] = {
        "model": cfg.model,
        "messages": messages,
        "temperature": temperature,
    }
    if max_tokens is not None:
        kwargs["max_tokens"] = max_tokens
    resp = await client.chat.completions.create(**kwargs)
    return (resp.choices[0].message.content or "").strip()


async def chat_stream(
    cfg: ResolvedModelConfig,
    messages: list[dict[str, str]],
    temperature: float = 0.2,
) -> AsyncIterator[str]:
    client = _build_client(cfg)
    stream = await client.chat.completions.create(
        model=cfg.model,
        messages=messages,
        temperature=temperature,
        stream=True,
    )
    async for chunk in stream:
        if chunk.choices and chunk.choices[0].delta and chunk.choices[0].delta.content:
            yield chunk.choices[0].delta.content


async def create_embeddings(
    cfg: ResolvedModelConfig,
    texts: list[str],
) -> list[list[float]]:
    if not texts:
        return []
    client = _build_client(cfg)
    resp = await client.embeddings.create(model=cfg.model, input=texts)
    ordered = sorted(resp.data, key=lambda item: item.index)
    return [list(item.embedding) for item in ordered]


def mask_api_key(key: str) -> str:
    if not key:
        return ""
    if len(key) <= 8:
        return "*" * len(key)
    return f"{key[:4]}...{key[-4:]}"


def mask_llm_config(cfg: dict[str, Any]) -> dict[str, Any]:
    out: dict[str, Any] = {}
    for role in ("translation", "chat", "embedding"):
        item = _normalize_role_dict(cfg.get(role))
        out[role] = {
            "base_url": item["base_url"],
            "api_key_masked": mask_api_key(item["api_key"]),
            "has_api_key": bool(item["api_key"]),
            "model": item["model"],
        }
    return out


def merge_llm_config_update(existing: dict[str, Any], incoming: dict[str, Any]) -> dict[str, Any]:
    result: dict[str, Any] = {}
    for role in ("translation", "chat", "embedding"):
        prev = _normalize_role_dict(existing.get(role))
        upd = incoming.get(role) or {}
        if not isinstance(upd, dict):
            result[role] = prev
            continue
        new_base = str(upd.get("base_url") if "base_url" in upd else prev["base_url"]).strip()
        new_model = str(upd.get("model") if "model" in upd else prev["model"]).strip()
        if "clear_api_key" in upd and upd["clear_api_key"]:
            new_key = ""
        elif "api_key" in upd and str(upd["api_key"]).strip():
            new_key = str(upd["api_key"]).strip()
        else:
            new_key = prev["api_key"]
        result[role] = {"base_url": new_base, "api_key": new_key, "model": new_model}
    return result
