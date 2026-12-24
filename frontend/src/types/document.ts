export type ImageAssetItem = {
  index?: number | null;
  page_index?: number | null;
  relative_path?: string | null;
  image_url: string;
  caption?: string | null;
  footnote?: string | null;
  bbox?: unknown;
};

export type StructuredBlockMetaItem = {
  block_id?: string | null;
  block_type?: string | null;
  page_index?: number | null;
  bbox?: number[] | null;
  text_excerpt?: string | null;
  heading_path?: string | null;
};

export type DocumentItem = {
  id: string;
  device_uuid: string;
  title: string;
  raw_content: string;
  raw_content_length?: number | null;
  content_preview?: string | null;
  content_is_preview?: boolean;
  source_url?: string | null;
  created_at: string | null;
  updated_at?: string | null;
  document_type?: string | null;
  parse_status?: string | null;
  quality_status?: string | null;
  quality_reason_code?: string | null;
  rag_status?: string | null;
  source_file_name?: string | null;
  image_assets?: ImageAssetItem[] | null;
  has_source_original?: boolean;
  source_mime_type?: string | null;
  source_sha256?: string | null;
  parser_provider?: string | null;
  structured_blocks_meta?: StructuredBlockMetaItem[] | null;
  indexability_level?: 'recommended' | 'caution' | 'blocked' | null;
  indexability_override?: boolean;
  indexability_reason?: string | null;
  document_purpose?: 'study' | 'record' | null;
};

export type UploadDocumentResponse = {
  task_id: string;
  doc_id: string;
  device_uuid: string;
  source_file_name: string;
  status: string;
  created_at: string;
};

export type ImportLinkDocumentPayload = {
  url: string;
  document_purpose?: 'study' | 'record' | null;
};

export type ImportLinkDocumentResponse = {
  doc_id: string;
  status: string;
  document_type: string;
  source_url: string;
  quality_status?: string | null;
  quality_reason?: string | null;
  quality_reason_code?: string | null;
};

export type DocumentParseTaskItem = {
  task_id: string;
  doc_id: string;
  device_uuid: string;
  source_file_name: string;
  status: string;
  rag_status?: string | null;
  provider: string;
  provider_task_id?: string | null;
  provider_batch_id?: string | null;
  vector_chunk_count?: number | null;
  vector_collection_count?: number | null;
  rag_error_code?: string | null;
  rag_error_message?: string | null;
  rag_error_detail?: string | null;
  error_message?: string | null;
  created_at: string;
  updated_at: string;
};
