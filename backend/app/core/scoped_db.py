"""WA-Q4 多租户隔离纵深防御：租户作用域 Supabase 客户端。

在"业务代码手写 `.eq(device_uuid)`"之外加一层**结构性**纵深防御：所有对租户表
（见下方 TENANT_TABLES，均含 `device_uuid` 列）的查询
都强制绑定当前设备——select / update / delete 自动追加 `device_uuid` 过滤，
insert / upsert 自动注入 `device_uuid`。业务层只需把 `get_supabase_client()` 包一层
`scoped_client(client, device_uuid)`，即便漏写 `.eq("device_uuid", ...)` 也不会跨租户读到/写到别人的数据。

用法：
    client = scoped_client(get_supabase_client(), device_uuid)
    client.table("documents").select("id, title").eq("id", doc_id).execute()
    # 等价于自动附带 .eq("device_uuid", device_uuid)，无法绕过。

非租户表（如健康探针）原样透传。配套 `tests/test_tenant_isolation_guard.py` 静态约束
业务层（app/api、app/services）不得裸用未包裹的 `get_supabase_client()`。

说明：
- `device_uuid` 的 UUID 格式校验已在请求边界由 `get_device_uuid` 完成（WA-Q2，见 [[deps]]）；
  此处只做"非空"守卫，避免误伤以非 UUID 设备串直接调用的内部单元测试。
- 更强的 DB 级兜底是 Supabase 行级安全（RLS）：见 `migrations/009_enable_rls_tenant_isolation.sql`，
  需在 Supabase 侧启用并切到 per-request 身份，作为后续补充层（与 E 泳道身份迁移协调）。
"""

from __future__ import annotations

# 含 device_uuid 列、必须按设备隔离的租户表（与 migrations 001/002/005/011/012/018/019/024/025/026 对齐）。
TENANT_TABLES = frozenset(
    {
        "documents",
        "mind_sync_archives",
        "document_podcasts",
        "pending_object_deletions",
        "background_jobs",
        "document_study_guides",
        "document_translations",
        "handwritten_index_cards",
        "learning_memories",
        "memory_links",
        "document_digests",
        "podcast_episodes",
        "podcast_segments",
        "podcast_audio_assets",
        "knowledge_nodes",
        "knowledge_aliases",
        "knowledge_mentions",
        "knowledge_edges",
        "knowledge_evidence",
    }
)

_DEVICE_COLUMN = "device_uuid"


class _ScopedQuery:
    """包裹某张租户表的 PostgREST 查询构造器，自动绑定 device_uuid 作用域。

    select / update / delete 入口先调底层动词，再链上 `.eq(device_uuid)` 后把底层
    构造器原样返回，业务层后续的 `.eq / .in_ / .order / .limit / .execute` 照常工作；
    insert / upsert 把 device_uuid 注入 payload（已含则按相同值覆盖，幂等）。
    """

    def __init__(self, table_builder, device_uuid: str) -> None:
        self._table = table_builder
        self._device_uuid = device_uuid

    def _inject(self, payload):
        if isinstance(payload, list):
            return [{**row, _DEVICE_COLUMN: self._device_uuid} for row in payload]
        return {**payload, _DEVICE_COLUMN: self._device_uuid}

    def select(self, *args, **kwargs):
        return self._table.select(*args, **kwargs).eq(_DEVICE_COLUMN, self._device_uuid)

    def insert(self, payload, *args, **kwargs):
        return self._table.insert(self._inject(payload), *args, **kwargs)

    def upsert(self, payload, *args, **kwargs):
        return self._table.upsert(self._inject(payload), *args, **kwargs)

    def update(self, payload, *args, **kwargs):
        return self._table.update(payload, *args, **kwargs).eq(_DEVICE_COLUMN, self._device_uuid)

    def delete(self, *args, **kwargs):
        return self._table.delete(*args, **kwargs).eq(_DEVICE_COLUMN, self._device_uuid)


class TenantScopedClient:
    """包裹 Supabase 客户端：租户表自动按 device_uuid 隔离，其余表/能力原样透传。"""

    def __init__(self, inner, device_uuid: str) -> None:
        if not device_uuid or not str(device_uuid).strip():
            # 没有租户键就查询租户表 = 可能读到/写到全部数据，直接拒绝（纵深防御）。
            raise ValueError("scoped_client requires a non-empty device_uuid")
        self._inner = inner
        self._device_uuid = device_uuid

    def table(self, name: str):
        if name in TENANT_TABLES:
            return _ScopedQuery(self._inner.table(name), self._device_uuid)
        return self._inner.table(name)

    def __getattr__(self, item):
        # 透传底层客户端的其余能力（rpc / storage / postgrest...），保持替换兼容。
        # 注：_inner / _device_uuid 已在 __init__ 写入实例字典，不会走到这里，无递归风险。
        return getattr(self._inner, item)


def scoped_client(inner, device_uuid: str) -> TenantScopedClient:
    """把原始 Supabase 客户端包成按设备隔离的租户作用域客户端。"""
    return TenantScopedClient(inner, device_uuid)
