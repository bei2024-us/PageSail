import { apiFetch } from './client';
import {
  buildByokHeadersForExplicitEphemeralRequest,
  loadByokConfig,
} from '../lib/byokPreferences';
import type { TargetLang } from './translations';

export type EphemeralPageMode = 'summary' | 'terminology' | 'translate' | 'checklist';

export type ChecklistDateStatus = 'explicit' | 'ambiguous' | 'unspecified';

export type EphemeralPageChecklistItem = {
  task: string;
  due_date?: string | null;
  due_date_status: ChecklistDateStatus;
  due_date_note?: string | null;
  format_requirement?: string | null;
  submission_method?: string | null;
  source_page: number;
  quote?: string | null;
};

export type EphemeralPageInput = {
  page_number: number;
  text: string;
};

export type EphemeralPageRequest = {
  pages: EphemeralPageInput[];
  mode: EphemeralPageMode;
  target_lang?: TargetLang;
  file_name?: string;
};

export type EphemeralPageTerminologyItem = {
  term: string;
  explanation: string;
  source_page: number;
  quote?: string | null;
};

export type EphemeralPageResponse = {
  mode: EphemeralPageMode;
  page_numbers: number[];
  coverage_label: string;
  model_version: string;
  content: string;
  terminology_items: EphemeralPageTerminologyItem[];
  checklist_items?: EphemeralPageChecklistItem[];
  target_lang?: TargetLang | null;
  persisted: false;
};

export async function processEphemeralPages(
  payload: EphemeralPageRequest,
  options: { userConfirmedDisclosure: boolean; signal?: AbortSignal },
): Promise<EphemeralPageResponse> {
  if (!options.userConfirmedDisclosure) {
    throw new Error('需要用户确认外发范围后才能执行选中页处理。');
  }
  const byokHeaders = buildByokHeadersForExplicitEphemeralRequest(loadByokConfig(), {
    userConfirmedDisclosure: true,
  });
  return apiFetch<EphemeralPageResponse>('/api/v1/llm/ephemeral-page', {
    method: 'POST',
    headers: byokHeaders,
    body: JSON.stringify(payload),
    signal: options.signal,
    timeoutMs: 50_000,
  });
}
