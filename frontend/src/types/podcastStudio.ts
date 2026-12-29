import type { EvidenceRef } from './evidence';

export type PodcastScope = 'single_doc' | 'mind_sync';
export type PodcastHostMode = 'solo' | 'dual';
export type PodcastMode = 'overview' | 'deep_dive' | 'debate' | 'qa' | 'review' | 'compare';
export type PodcastLength = 'short' | 'medium' | 'long';
export type PodcastDensity = 'relaxed' | 'balanced' | 'dense';
export type PodcastSpeechRate = 'slow' | 'normal' | 'fast';
export type PodcastHostVoice = 'Cherry' | 'Serena' | 'Elias' | 'Ethan' | 'Neil' | 'Eldric Sage';
export type PodcastSpeaker = '主持人A' | '主持人B';
export type PodcastScriptEngine =
  | 'llm_byok'
  | 'llm_platform'
  | 'llm_byok_reviewed'
  | 'llm_platform_reviewed'
  | 'user_edited';
export type PodcastEpisodeStatus = 'draft' | 'planning' | 'synthesizing' | 'ready' | 'partial_failed' | 'failed';
export type PodcastSegmentStatus = 'pending' | 'synthesizing' | 'ready' | 'failed';

export interface PodcastOutlineSection {
  id: string;
  title: string;
  goal: string;
  doc_ids: string[];
  paragraph_ids: string[];
}

export interface PodcastSegmentDraftInput {
  section_title: string;
  speaker: PodcastSpeaker;
  voice?: PodcastHostVoice | null;
  text: string;
  evidence_refs: EvidenceRef[];
}

export interface PodcastCacheStats {
  total_segments: number;
  reused_segments: number;
  pending_synthesis_segments: number;
  ready_segments: number;
  failed_segments: number;
}

export interface PodcastSegmentItem {
  segment_id: string;
  episode_id: string;
  position: number;
  section_title: string;
  speaker: PodcastSpeaker;
  voice: string;
  speech_rate: PodcastSpeechRate;
  text: string;
  evidence_refs: EvidenceRef[];
  content_fingerprint: string;
  status: PodcastSegmentStatus;
  audio_asset_id: string | null;
  cache_hit: boolean;
  duration_ms: number;
  start_ms: number | null;
  end_ms: number | null;
  error_code: string | null;
  error_message: string | null;
}

export interface PodcastEpisodeTranscriptItem {
  id: string;
  speaker: string;
  text: string;
  voice?: string | null;
  startTime?: number | null;
  endTime?: number | null;
  measuredTiming?: boolean;
  source_doc_id?: string;
  source_paragraph_id?: string | null;
  source_paragraph_index?: number;
  evidence_refs?: EvidenceRef[];
}

export interface PodcastEpisodeItem {
  episode_id: string;
  device_uuid: string;
  scope: PodcastScope;
  source_doc_ids: string[];
  legacy_document_podcast_id: string | null;
  legacy_mind_sync_archive_id: string | null;
  mode: PodcastMode;
  focus_topic: string;
  target_length: PodcastLength;
  density: PodcastDensity;
  host_a: string;
  host_b: string;
  speech_rate: PodcastSpeechRate;
  host_mode: PodcastHostMode;
  preset_id: string;
  preset_name: string;
  review_meta: Record<string, unknown>;
  script_engine: PodcastScriptEngine;
  fallback_reason: string | null;
  theme: string;
  outline: PodcastOutlineSection[];
  status: PodcastEpisodeStatus;
  revision: number;
  options_fingerprint: string;
  stitched_audio_url: string;
  duration_sec: number;
  progress_sec: number;
  error_code: string | null;
  error_message: string | null;
  script_text: string;
  transcript: PodcastEpisodeTranscriptItem[];
  segments: PodcastSegmentItem[];
  cache_stats: PodcastCacheStats;
  capabilities: string[];
  created_at: string;
  updated_at: string;
}

export interface PodcastPlanPayload {
  scope: PodcastScope;
  source_doc_ids: string[];
  host_mode?: PodcastHostMode;
  mode?: PodcastMode;
  focus_topic?: string;
  target_length?: PodcastLength;
  density?: PodcastDensity;
  host_a?: PodcastHostVoice;
  host_b?: PodcastHostVoice;
  speech_rate?: PodcastSpeechRate;
  preset_id?: string;
  preset_name?: string;
  use_llm?: boolean;
}

export interface PodcastGeneratePayload {
  scope: PodcastScope;
  source_doc_ids: string[];
  host_mode?: PodcastHostMode;
  mode?: PodcastMode;
  focus_topic?: string;
  target_length?: PodcastLength;
  density?: PodcastDensity;
  host_a?: PodcastHostVoice;
  host_b?: PodcastHostVoice;
  speech_rate?: PodcastSpeechRate;
  preset_id?: string;
  preset_name?: string;
  force_regenerate?: boolean;
  sync?: boolean;
}

export interface PodcastEpisodeProgressPayload {
  progress_sec: number;
  duration_sec: number;
}

export interface PodcastEpisodeProgressResponse extends PodcastEpisodeProgressPayload {
  episode_id: string;
  device_uuid: string;
  updated_at: string;
}

export interface PodcastAutoTriggerPayload {
  enabled?: boolean;
  period_days?: number;
  min_new_docs?: number;
  host_mode?: PodcastHostMode;
  mode?: PodcastMode;
  target_length?: PodcastLength;
  density?: PodcastDensity;
  host_a?: PodcastHostVoice;
  host_b?: PodcastHostVoice;
  speech_rate?: PodcastSpeechRate;
  preset_id?: string;
  preset_name?: string;
}

export interface PodcastAutoTriggerResponse {
  status: 'triggered' | 'skipped';
  reason: string;
  episode: PodcastEpisodeItem | null;
  new_doc_count: number;
  period_days: number;
  min_new_docs: number;
}

export const PODCAST_HOST_MODE_OPTIONS: ReadonlyArray<{
  value: PodcastHostMode;
  label: string;
  hint: string;
}> = [
  { value: 'solo', label: '单主持人', hint: '独白领读，单一音色' },
  { value: 'dual', label: '双人对谈', hint: '双角色互补拆解' },
];

export interface PodcastScriptUpdatePayload {
  expected_revision: number;
  theme?: string;
  outline?: PodcastOutlineSection[];
  host_a?: PodcastHostVoice;
  host_b?: PodcastHostVoice;
  speech_rate?: PodcastSpeechRate;
  segments: PodcastSegmentDraftInput[];
}

export interface PodcastSynthesizePayload {
  segment_ids?: string[];
  force_resynthesize?: boolean;
  sync?: boolean;
}

export interface PodcastEpisodeDeleteResponse {
  episode_id: string;
  deleted: boolean;
  deleted_audio: boolean;
}

export const PODCAST_MODE_OPTIONS: ReadonlyArray<{
  value: PodcastMode;
  label: string;
  hint: string;
}> = [
  { value: 'overview', label: '速览', hint: '快速抓住主线与结论' },
  { value: 'deep_dive', label: '精讲', hint: '拆解核心论据与机制' },
  { value: 'debate', label: '辩论', hint: '正反质询与边界条件' },
  { value: 'qa', label: '问答', hint: '围绕高频疑问逐段拆解' },
  { value: 'review', label: '复盘', hint: '总结重点与下一步验证' },
  { value: 'compare', label: '对照', hint: '多视角共性与冲突对比' },
];

export const PODCAST_LENGTH_OPTIONS: ReadonlyArray<{
  value: PodcastLength;
  label: string;
}> = [
  { value: 'short', label: '精简（约4句）' },
  { value: 'medium', label: '标准（约6句）' },
  { value: 'long', label: '深度（约10句）' },
];

export const PODCAST_DENSITY_OPTIONS: ReadonlyArray<{
  value: PodcastDensity;
  label: string;
}> = [
  { value: 'relaxed', label: '舒缓' },
  { value: 'balanced', label: '均衡' },
  { value: 'dense', label: '紧凑' },
];
