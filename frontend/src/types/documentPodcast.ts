export type DocumentPodcastTranscriptChunk = {
  id: string;
  speaker: string;
  text: string;
  source_doc_id: string;
  source_paragraph_id?: string | null;
  source_paragraph_index: number;
};

export type DocumentPodcastItem = {
  podcast_id: string;
  doc_id: string;
  device_uuid: string;
  theme: string;
  status: string;
  audio_url: string;
  script_text: string;
  error_code?: string | null;
  error_message?: string | null;
  progress_sec: number;
  duration_sec: number;
  transcript?: DocumentPodcastTranscriptChunk[];
  created_at: string;
};

export type DocumentPodcastGeneratePayload = {
  force_regenerate?: boolean;
  speech_rate?: 'slow' | 'normal' | 'fast';
  tts_voice?: 'Elias' | 'Ethan';
  host_a?: string;
  host_b?: string;
};

export type DocumentPodcastProgressPayload = {
  progress_sec: number;
  duration_sec: number;
};

export type DocumentPodcastProgressResponse = {
  podcast_id: string;
  doc_id: string;
  device_uuid: string;
  progress_sec: number;
  duration_sec: number;
  updated_at: string;
};
