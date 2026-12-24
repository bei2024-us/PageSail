export type RagHitSource = 'bm25_local' | 'on_device_vector' | 'cloud';
export type LegacyRagHitSource = 'local';
export type RagHitSourceValue = RagHitSource | LegacyRagHitSource;
export type SourceOrigin = 'original_doc' | 'user_note' | 'ai_verified_note';

export type RagInlineHit = {
  doc_id: string;
  chunk_id: string;
  content: string;
  score: number;
  embedding_score?: number | null;
  rerank_score?: number | null;
  rag_hit_source?: RagHitSourceValue | null;
  source_origin?: SourceOrigin | null;
  section_title?: string | null;
  content_type?: string | null;
  chunk_strategy?: string | null;
  parent_chunk_id?: string | null;
  stable_paragraph_id?: string | null;
  page_index?: number | null;
};

export type RagInlineRequest = {
  current_text: string;
  top_k?: number;
  exclude_doc_id?: string;
  scope_doc_ids?: string[] | null;
};

export type RagInlineResponse = {
  hits: RagInlineHit[];
  trace?: RagRetrievalTrace | null;
};

export type RagRetrievalTrace = {
  embedding_provider: string;
  embedding_model: string;
  collection_name: string;
  requested_top_k: number;
  candidate_count: number;
  returned_count: number;
  rerank_enabled: boolean;
  rerank_applied: boolean;
  rerank_model?: string | null;
  rerank_error?: string | null;
  degraded_note?: string | null;
  latency_ms: number;
  collection_version?: string;
  scope_applied?: boolean;
  cache_hit?: boolean;
};

export type VectorSyncStatusResponse = {
  device_uuid: string;
  server_version: string;
  total_vectors: number;
  collection_name: string;
};

export type VectorSyncPullResponse = {
  synced: boolean;
  device_uuid: string;
  server_version: string;
  total_vectors: number;
  collection_name: string;
};

export type VectorSyncDeltaRequest = {
  last_version?: string;
  cursor?: string;
  limit?: number;
  doc_ids?: string[];
};

export type VectorChunkItem = {
  chunk_id: string;
  doc_id: string;
  content: string;
  chunk_index: number;
  source_url?: string | null;
  section_title?: string | null;
  content_type?: string | null;
  chunk_strategy?: string | null;
  parent_chunk_id?: string | null;
  stable_paragraph_id?: string | null;
  page_index?: number | null;
  parse_status?: string | null;
  quality_status?: string | null;
  quality_reason_code?: string | null;
  rag_status?: string | null;
  source_origin?: SourceOrigin | null;
};

export type VectorSyncDeltaResponse = {
  synced: boolean;
  device_uuid: string;
  server_version: string;
  total_vectors: number;
  collection_name: string;
  is_full_sync: boolean;
  next_cursor?: string | null;
  returned_count?: number;
  has_more?: boolean;
  chunks: VectorChunkItem[];
};
