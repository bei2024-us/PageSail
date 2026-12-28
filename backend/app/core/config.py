"""Application configuration management."""

from pathlib import Path
from typing import Literal

from pydantic_settings import BaseSettings, SettingsConfigDict

BASE_DIR = Path(__file__).resolve().parents[2]


class Settings(BaseSettings):
    """Runtime settings loaded from environment variables."""

    supabase_url: str
    supabase_service_key: str

    background_worker_mode: Literal["inline", "pg_worker"] = "inline"
    worker_poll_interval_sec: float = 2.0
    worker_max_concurrent_per_device: int = 2
    worker_heartbeat_interval_sec: float = 15.0
    worker_stale_lock_minutes: int = 10
    worker_retry_base_backoff_sec: float = 15.0

    oss_access_key_id: str = ""
    oss_access_key_secret: str = ""
    oss_bucket: str = ""
    oss_endpoint: str = ""

    chroma_persist_path: str = "./chroma_data"
    chroma_collection_name: str = "readverse_chunks_qwen_v4_2048"
    chroma_v2_collection_name: str = "readverse_chunks_qwen_v4_2048_cosine_v2"
    chroma_use_v2_cosine_collection: bool = False
    chroma_distance_space: str = "cosine"

    jina_api_key: str = ""

    ai_provider: str = "qwen"
    llm_provider: str = "qwen"
    embedding_provider: str = "qwen"
    tts_provider: str = "qwen"
    # 0: require BYOK (403 byok_required); N>0: N platform calls/device/day
    # (429 free_quota_exceeded); -1: unlimited platform fallback for local dev/tests.
    byok_platform_free_daily_quota: int = 0
    qwen_api_key: str = ""
    qwen_compatible_base_url: str = "https://dashscope.aliyuncs.com/compatible-mode/v1"
    qwen_text_model: str = "qwen3.7-max"
    # 摘要首选模型超时后的回退模型；默认与首选相同（仅缩短上下文 + 超时重试，不换模型）。
    # 如需让回退真正切到更快/更省的模型，在 .env 把 QWEN_TEXT_FALLBACK_MODEL 指向它。
    qwen_text_fallback_model: str = "qwen3.7-max"
    qwen_embedding_model: str = "text-embedding-v4"
    qwen_embedding_dimension: int = 2048
    qwen_embedding_timeout_sec: float = 120.0
    qwen_embedding_max_retries: int = 3
    qwen_embedding_retry_base_delay_sec: float = 1.0
    qwen_rerank_model: str = "qwen3-rerank"
    qwen_rerank_url: str = "https://dashscope.aliyuncs.com/compatible-api/v1/reranks"
    rag_min_embedding_score: float = 0.2
    rag_hybrid_lexical_enabled: bool = True
    rag_hybrid_rrf_k: int = 60
    rag_hybrid_lexical_weight: float = 0.85
    rag_hybrid_max_lexical_candidates: int = 40
    rag_hybrid_min_lexical_score: float = 0.35
    rag_rerank_enabled: bool = True
    rag_rerank_top_n: int = 8
    rag_min_rerank_score: float = 0.40
    rag_max_per_doc: int = 2
    rag_rerank_score_gap_threshold: float = 0.15
    rag_query_cache_enabled: bool = True
    rag_query_cache_ttl_sec: float = 300.0
    rag_query_cache_max_entries: int = 256
    rag_rerank_instruct: str = "Given a web search query, retrieve relevant passages that answer the query."
    qwen_summary_enable_thinking: bool = False
    qwen_reader_qa_enable_thinking: bool = False
    qwen_asr_model: str = "qwen3-asr-flash"
    qwen_tts_model: str = "qwen3-tts-flash"
    qwen_tts_endpoint: str = "https://dashscope.aliyuncs.com/api/v1/services/aigc/multimodal-generation/generation"
    oss_region: str = ""
    oss_security_token: str = ""
    qwen_tts_voice: str = "Elias"
    qwen_tts_voice_a: str = "Cherry"
    qwen_tts_voice_b: str = "Neil"
    # DashScope qwen-tts 单次合成输入「计长」上限：汉字按 2、其他按 1，上限 600。
    # 实测：300 汉字=600 单位 OK，310 汉字=620 单位→HTTP 400；超限须分句合成。
    qwen_tts_max_input_length: int = 600
    ai_trust_env_proxy: bool = False

    # Runtime environment: production enforces fail-closed security invariants.
    app_env: Literal["development", "staging", "production"] = "development"

    # P0 device boundary hardening. When enabled, every request must provide
    # X-Device-Secret; the backend binds its hash to X-Device-UUID on first use.
    device_secret_auth_required: bool = True
    # BE-09: refuse silent first-login binding for unbound UUIDs that already own data.
    allow_legacy_unbound_device_bind: bool = False

    # WA-Q1 付费接口限流 + 全局每日配额硬上限（保护答辩现场账单）。
    # 默认阈值：单用户正常阅读/提问远低于 20/min、300/day，不会被误限；
    # IP 60/min 兼顾少量 NAT 共享；全局 5000/day 为账单兜底硬上限。
    rate_limit_enabled: bool = True
    rate_limit_per_device_per_min: int = 20
    rate_limit_per_device_per_day: int = 300
    rate_limit_per_ip_per_min: int = 60
    rate_limit_global_per_day: int = 5000
    rate_limit_db_path: str = "./rate_limit.sqlite3"
    # Only honor X-Forwarded-For when a trusted reverse proxy strips user-supplied
    # forwarding headers before requests reach the app.
    rate_limit_trust_forwarded_for: bool = False
    # Only enable RFC 2544 fake-IP DNS compatibility (198.18.0.0/15) in local dev environments.
    allow_fake_ip_dns: bool = False

    # P1 input/egress guardrails. Host allowlist is optional: empty means any
    # public DNS/IP is allowed after private/link-local/loopback blocking.
    outbound_http_allowed_hosts: str = ""
    link_import_max_response_bytes: int = 2 * 1024 * 1024
    audio_proxy_max_bytes: int = 50 * 1024 * 1024
    document_upload_max_bytes: int = 25 * 1024 * 1024
    voice_note_upload_max_bytes: int = 25 * 1024 * 1024

    # Accept legacy settings while PaddleOCR routing is temporarily disabled.
    document_parser_provider: Literal["auto", "mineru", "paddleocr"] = "mineru"
    paddleocr_api_key: str = ""
    paddleocr_job_url: str = ""
    baidu_api_key: str = ""
    baidu_job_url: str = ""
    paddleocr_model: str = "PaddleOCR-VL-1.5"
    paddleocr_poll_interval_sec: float = 2.0
    paddleocr_poll_timeout_sec: float = 180.0
    paddleocr_http_timeout_sec: float = 60.0

    @property
    def effective_paddleocr_api_key(self) -> str:
        return (self.paddleocr_api_key or self.baidu_api_key).strip()

    @property
    def effective_paddleocr_job_url(self) -> str:
        return (self.paddleocr_job_url or self.baidu_job_url or "https://paddleocr.aistudio-app.com/api/v2/ocr/jobs").strip()

    mineru_api_key: str = ""
    mineru_base_url: str = "https://mineru.net/api"
    mineru_model_version: str = "vlm"
    mineru_language: str = "ch"
    mineru_enable_formula: bool = True
    mineru_enable_table: bool = True
    mineru_is_ocr: bool = False
    mineru_no_cache: bool = False
    mineru_cache_tolerance: int = 900
    mineru_poll_interval_sec: float = 2.0
    mineru_poll_timeout_sec: float = 180.0
    mineru_http_timeout_sec: float = 60.0
    mineru_http_max_retries: int = 3
    mineru_http_retry_base_delay_sec: float = 1.0

    model_config = SettingsConfigDict(
        env_file=str(BASE_DIR / ".env"),
        env_file_encoding="utf-8",
        extra="ignore",  # Shared dotenv files can contain unrelated service settings.
    )


settings = Settings()
