export type MindSyncArchiveItem = {
  archive_id: string;
  device_uuid: string;
  theme: string;
  status: string;
  audio_url: string;
  transcript?: import('../store/useAppStore').TranscriptItem[];
  script_text: string;
  error_code?: string | null;
  error_message?: string | null;
  source_doc_ids: string[];
  progress_sec: number;
  duration_sec: number;
  created_at: string;
};

export type MindSyncTriggerPayload = {
  force_regenerate?: boolean;
  source_doc_ids?: string[];
  speech_rate?: 'slow' | 'normal' | 'fast';
  tts_voice?: 'Elias' | 'Ethan';
  host_a?: string;
  host_b?: string;
};

export type AutoMindSyncTriggerRequest = {
  enabled?: boolean;
  period_days?: number;
  min_new_docs?: number;
  max_source_docs?: number;
  dry_run?: boolean;
};

export type AutoMindSyncTriggerReason =
  | 'triggered'
  | 'disabled'
  | 'pending_exists'
  | 'not_due'
  | 'not_enough_new_docs'
  | 'no_documents'
  | 'dry_run';

export type AutoMindSyncTriggerResponse = {
  status: 'triggered' | 'skipped';
  reason: AutoMindSyncTriggerReason;
  archive: MindSyncArchiveItem | null;
  latest_archive_at?: string | null;
  next_eligible_at?: string | null;
  new_doc_count: number;
  period_days: number;
  min_new_docs: number;
};

export type MindSyncProgressPayload = {
  progress_sec: number;
  duration_sec: number;
};

export type MindSyncProgressResponse = {
  archive_id: string;
  device_uuid: string;
  progress_sec: number;
  duration_sec: number;
  updated_at: string;
};

export type MindSyncDeleteResponse = {
  archive_id: string;
  deleted: boolean;
  deleted_audio: boolean;
};
