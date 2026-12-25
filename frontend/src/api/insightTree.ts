import { apiFetch } from './client';
import type {
  InsightTreeEvidencePayload,
  InsightTreeEvidenceResponse,
  InsightTreeGeneratePayload,
  InsightTreeGenerateResponse,
} from '../types/insightTree';

export const generateInsightTree = (payload: InsightTreeGeneratePayload = {}) =>
  apiFetch<InsightTreeGenerateResponse>('/api/v1/insight-tree/generate', {
    method: 'POST',
    timeoutMs: 60_000,
    body: JSON.stringify(payload),
  });

export const fetchInsightTreeEvidence = (payload: InsightTreeEvidencePayload) =>
  apiFetch<InsightTreeEvidenceResponse>('/api/v1/insight-tree/evidence', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
