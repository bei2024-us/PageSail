import { createDocument, fetchDocumentParseTask, importLinkDocument, uploadDocument, uploadVoiceNote } from '../api/documents';
import { updateDocumentPurpose } from '../api/studyGuides';
import { isPassiveCloudBlocked } from '../lib/outboundPolicy';
import { isNonLibrarySessionActive } from '../lib/tempReadingBridge';
import { getUserWebUrlIdentity } from '../lib/userWebUrl';
import { useAppStore } from '../store/useAppStore';
import type { DocumentItem, DocumentParseTaskItem } from '../types/document';
import {
  acquireUploadReplayLease,
  getPendingUploadLabel,
  LocalUploadStorageError,
  markPendingFileUploadAsProcessing,
  markPendingVoiceUploadAsProcessing,
  readPendingFileBlob,
  readPendingUploadsForReplay,
  releaseUploadReplayLease,
  removePendingUploadById,
  renewUploadReplayLease,
  writeLatestReplaySummary,
  type ReplaySummary,
} from './uploadQueue';
import { isRetryableUploadReplayError } from './uploadRetryClassifier';

export const AUTO_NETWORK_BACKOFF_MS = 30_000;
export const MAX_AUTO_NETWORK_BACKOFF_MS = 300_000;

let autoNetworkBackoffUntil = 0;
let consecutiveReplayFailures = 0;
let lastFetchDocumentsCall = 0;
let replayInFlight = false;

type ReplaySummaryListener = (summary: ReplaySummary) => void;
const replaySummaryListeners = new Set<ReplaySummaryListener>();

type ReadyImportListener = (docId: string) => void;
const readyImportListeners = new Set<ReadyImportListener>();

export const subscribeReplaySummary = (listener: ReplaySummaryListener): (() => void) => {
  replaySummaryListeners.add(listener);
  return () => {
    replaySummaryListeners.delete(listener);
  };
};

export const emitReplaySummary = (summary: ReplaySummary): void => {
  writeLatestReplaySummary(summary);
  replaySummaryListeners.forEach((listener) => listener(summary));
};

export const subscribeReadyImport = (listener: ReadyImportListener): (() => void) => {
  readyImportListeners.add(listener);
  return () => {
    readyImportListeners.delete(listener);
  };
};

export const inAutoNetworkBackoff = (): boolean => Date.now() < autoNetworkBackoffUntil;

export const enterAutoNetworkBackoff = (durationMs = AUTO_NETWORK_BACKOFF_MS): void => {
  autoNetworkBackoffUntil = Date.now() + durationMs;
};

export const clearAutoNetworkBackoff = (): void => {
  autoNetworkBackoffUntil = 0;
};

export const canAttemptAutoNetwork = (): boolean => {
  if (inAutoNetworkBackoff()) {
    return false;
  }
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return false;
  }
  return true;
};

export const shouldAttemptSilentDocumentFetch = (now = Date.now()): boolean => {
  if (now - lastFetchDocumentsCall <= 5000) {
    return false;
  }
  lastFetchDocumentsCall = now;
  return true;
};

export const markDocumentsFetchedNow = (): void => {
  lastFetchDocumentsCall = Date.now();
};

export const shouldQueueAsOfflineTask = (rawError: string): boolean =>
  isRetryableUploadReplayError(rawError, 'file');

export const shouldQueueLinkImportAsOfflineTask = (rawError: string): boolean =>
  isRetryableUploadReplayError(rawError, 'link');

export const explainDocumentsError = (rawError: string): string => {
  const text = rawError.toLowerCase();
  if (text.includes('failed to fetch') || text.includes('network') || text.includes('connection')) {
    return '网络连接异常，请检查网络后重试。';
  }
  if (text.includes('timeout') || text.includes('timed out')) {
    return '请求超时，服务器响应较慢，请稍后重试。';
  }
  if (text.includes('401') || text.includes('403')) {
    return '服务鉴权异常，暂时无法拉取文档，请稍后再试。';
  }
  if (text.includes('404')) {
    return '文档服务暂不可用，请稍后重试。';
  }
  if (text.includes('429')) {
    return '当前请求较多，请稍后再试。';
  }
  if (text.includes('500') || text.includes('502') || text.includes('503') || text.includes('504')) {
    return '服务器暂时异常，正在恢复中，请稍后重试。';
  }
  return '文档服务出现异常，请稍后重试。';
};

export const explainUploadError = (rawError: string): string => {
  const text = rawError.toLowerCase();
  if (text.includes('400')) {
    return '文件格式不支持，当前仅支持 PDF / DOC / DOCX 等文档格式。';
  }
  if (text.includes('413')) {
    return '文件体积过大，请换一个更小的文件后重试。';
  }
  if (text.includes('network') || text.includes('failed to fetch') || text.includes('connection')) {
    return '网络连接异常，请检查网络后重试。';
  }
  return '解析失败，请稍后重试。';
};

export const explainLinkImportError = (rawError: string): string => {
  const text = rawError.toLowerCase();
  if (text.includes('400')) {
    return '网址格式不支持，仅支持公开的 http:// 或 https:// 网页地址。';
  }
  if (text.includes('401') || text.includes('403')) {
    return '当前链接服务鉴权异常，请稍后重试。';
  }
  if (text.includes('404')) {
    return '网页不可达，请检查网址或稍后重试。';
  }
  if (text.includes('429')) {
    return '当前解析请求较多，请稍后重试。';
  }
  if (text.includes('500') || text.includes('502') || text.includes('503') || text.includes('504')) {
    return '网页解析服务暂时异常，请稍后重试。';
  }
  if (text.includes('network') || text.includes('failed to fetch') || text.includes('connection')) {
    return '网络连接异常，请检查网络后重试。';
  }
  return '网页不可达或解析失败，请检查网址后重试。';
};

export const getTaskRagStatus = (task: DocumentParseTaskItem): string =>
  task.rag_status?.trim().toLowerCase() || '';

export const getTaskRagMessage = (task: DocumentParseTaskItem): string | null => {
  const ragStatus = getTaskRagStatus(task);
  const message = task.rag_error_message || task.error_message || '';
  if (ragStatus === 'failed') {
    return message
      ? `文档可读，但暂未加入知识库：${message}`
      : '文档可读，但 RAG 入库失败，暂未加入知识库。';
  }
  if (ragStatus === 'skipped') {
    return message
      ? `文档可读，但已跳过知识库入库：${message}`
      : '文档可读，但已按规则跳过知识库入库。';
  }
  return null;
};

export const formatReadyTaskMessage = (task: DocumentParseTaskItem): string => {
  const ragMessage = getTaskRagMessage(task);
  if (ragMessage) {
    return ragMessage;
  }
  if (getTaskRagStatus(task) === 'ready' && typeof task.vector_chunk_count === 'number') {
    return `文件解析完成，已同步到文档列表，并加入知识库（${task.vector_chunk_count} 个片段）。`;
  }
  return '文件解析完成，已同步到文档列表。';
};

const findExistingLinkDocument = (sourceUrl: string): DocumentItem | null => {
  const target = getUserWebUrlIdentity(sourceUrl);
  if (!target) {
    return null;
  }
  const docs = useAppStore.getState().documents;
  return docs.find((item) => getUserWebUrlIdentity(item.source_url) === target) ?? null;
};

export type RunUploadQueueReplayOptions = {
  force?: boolean;
  isActive?: () => boolean;
  fetchDocuments: (options?: { silent?: boolean }) => Promise<unknown>;
  refreshPendingUploadCount: () => void;
  onSyncedDocIds?: (docIds: string[]) => void;
  onReadyImport?: (docId: string) => void;
  onSummary?: (summary: ReplaySummary) => void;
};

export const runUploadQueueReplay = async ({
  force = false,
  isActive = () => true,
  fetchDocuments,
  refreshPendingUploadCount,
  onSyncedDocIds,
  onReadyImport,
  onSummary,
}: RunUploadQueueReplayOptions): Promise<ReplaySummary | null> => {
  if (replayInFlight) {
    return null;
  }
  if (!force && (!isActive() || isPassiveCloudBlocked() || isNonLibrarySessionActive() || !canAttemptAutoNetwork())) {
    return null;
  }

  const pendingTasks = await readPendingUploadsForReplay();
  if (pendingTasks.length === 0) {
    return null;
  }

  const leaseOwner = `bridge_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
  const hasLease = await acquireUploadReplayLease(leaseOwner, 45_000);
  if (!hasLease) {
    return null;
  }

  replayInFlight = true;
  const leaseTimer = window.setInterval(() => {
    void renewUploadReplayLease(leaseOwner, 45_000);
  }, 15_000);
  let successCount = 0;
  let failedCount = 0;
  let processingCount = 0;
  let shouldRefreshDocuments = false;
  const completedImports = new Map<string, string>();
  const syncedDocIds = new Set<string>();
  const summaryItems: ReplaySummary['items'] = [];

  try {
    if (pendingTasks.some((task) => task.kind === 'link')) {
      try {
        await fetchDocuments({ silent: true });
      } catch {
        // fetchDocuments internally falls back to cache when possible.
      }
    }

    for (const task of pendingTasks) {
      if (!force && (!isActive() || isPassiveCloudBlocked() || isNonLibrarySessionActive())) break;
      const taskExpectation = {
        expectedRevision: task.revision,
        expectedStatus: task.status,
      };
      try {
        if (task.kind === 'text') {
          const title = task.payload.title?.trim() || '离线文本速记';
          const rawContent = task.payload.raw_content?.trim();
          if (!rawContent) {
            if (await removePendingUploadById(task.id, taskExpectation)) {
              failedCount += 1;
              summaryItems.push({
                taskId: task.id,
                kind: task.kind,
                label: getPendingUploadLabel(task),
                outcome: 'failed',
                message: '内容为空，已跳过该任务。',
              });
            }
            continue;
          }
          const response = await createDocument({
            title,
            raw_content: rawContent,
            document_purpose: task.documentPurpose,
          }, task.id);
          syncedDocIds.add(response.doc_id);
          completedImports.set(task.id, response.doc_id);
          await removePendingUploadById(task.id, taskExpectation);
          successCount += 1;
          shouldRefreshDocuments = true;
          summaryItems.push({
            taskId: task.id,
            kind: task.kind,
            label: getPendingUploadLabel(task),
            outcome: 'success',
            message: '已同步为正式文档。',
          });
          continue;
        }

        if (task.kind === 'link') {
          const url = task.payload.url?.trim();
          if (!url) {
            if (await removePendingUploadById(task.id, taskExpectation)) {
              failedCount += 1;
              summaryItems.push({
                taskId: task.id,
                kind: task.kind,
                label: getPendingUploadLabel(task),
                outcome: 'failed',
                message: '链接为空，已跳过该任务。',
              });
            }
            continue;
          }
          const existingLinkDocument = findExistingLinkDocument(url);
          if (existingLinkDocument) {
            completedImports.set(task.id, existingLinkDocument.id);
            await removePendingUploadById(task.id, taskExpectation);
            successCount += 1;
            summaryItems.push({
              taskId: task.id,
              kind: task.kind,
              label: getPendingUploadLabel(task),
              outcome: 'success',
              message: '同源网页已存在，已跳过重复导入。',
            });
            continue;
          }
          const response = await importLinkDocument({ url, document_purpose: task.documentPurpose }, task.id);
          syncedDocIds.add(response.doc_id);
          completedImports.set(task.id, response.doc_id);
          await removePendingUploadById(task.id, taskExpectation);
          successCount += 1;
          shouldRefreshDocuments = true;
          summaryItems.push({
            taskId: task.id,
            kind: task.kind,
            label: getPendingUploadLabel(task),
            outcome: 'success',
            message: '网页已重新抓取并入库。',
          });
          continue;
        }

        if (task.kind === 'voice') {
          if (task.status === 'pending') {
            const voiceFile = await readPendingFileBlob(task.id);
            if (!force && isNonLibrarySessionActive()) break;
            if (!voiceFile) {
              if (await removePendingUploadById(task.id, taskExpectation)) {
                failedCount += 1;
                summaryItems.push({
                  taskId: task.id,
                  kind: task.kind,
                  label: getPendingUploadLabel(task),
                  outcome: 'failed',
                  message: '本地录音副本缺失，任务已移除。',
                });
              }
              continue;
            }

            const response = await uploadVoiceNote({
              file: voiceFile,
              durationSec: task.payload.durationSec,
              note: task.payload.note,
              document_purpose: task.documentPurpose,
            }, task.id);
            const transitioned = await markPendingVoiceUploadAsProcessing(task.id, {
              remoteDocId: response.doc_id,
            }, taskExpectation);
            if (transitioned) {
              processingCount += 1;
              shouldRefreshDocuments = true;
              summaryItems.push({
                taskId: task.id,
                kind: task.kind,
                label: getPendingUploadLabel(task),
                outcome: 'processing',
                message: '录音已上传，正在后台转写与生成总结。',
              });
            }
            continue;
          }

          const remoteDocId = task.payload.remoteDocId?.trim();
          if (!remoteDocId) {
            if (await removePendingUploadById(task.id, taskExpectation)) {
              failedCount += 1;
              summaryItems.push({
                taskId: task.id,
                kind: task.kind,
                label: getPendingUploadLabel(task),
                outcome: 'failed',
                message: '远端语音文档标识缺失，任务已移除。',
              });
            }
            continue;
          }

          await fetchDocuments({ silent: true });
          const matchedVoiceDoc = useAppStore.getState().findDocumentById(remoteDocId);
          if (!matchedVoiceDoc) {
            processingCount += 1;
            summaryItems.push({
              taskId: task.id,
              kind: task.kind,
              label: getPendingUploadLabel(task),
              outcome: 'processing',
              message: '后台处理中，稍后会继续跟进语音转写结果。',
            });
            continue;
          }

          if (matchedVoiceDoc.parse_status === 'ready') {
            if (task.documentPurpose && matchedVoiceDoc.document_purpose !== task.documentPurpose) {
              await updateDocumentPurpose(remoteDocId, task.documentPurpose);
            }
            await removePendingUploadById(task.id, taskExpectation);
            successCount += 1;
            shouldRefreshDocuments = true;
            syncedDocIds.add(remoteDocId);
            summaryItems.push({
              taskId: task.id,
              kind: task.kind,
              label: getPendingUploadLabel(task),
              outcome: 'success',
              message: '语音速记处理完成，已同步到文档列表。',
            });
            continue;
          }

          if (matchedVoiceDoc.parse_status === 'error') {
            await removePendingUploadById(task.id, taskExpectation);
            failedCount += 1;
            summaryItems.push({
              taskId: task.id,
              kind: task.kind,
              label: getPendingUploadLabel(task),
              outcome: 'failed',
              message: '语音速记后台处理失败。',
            });
            continue;
          }

          processingCount += 1;
          summaryItems.push({
            taskId: task.id,
            kind: task.kind,
            label: getPendingUploadLabel(task),
            outcome: 'processing',
            message: '语音速记仍在后台处理中，稍后会继续跟进。',
          });
          continue;
        }

        if (task.status === 'pending') {
          const file = await readPendingFileBlob(task.id);
          if (!force && isNonLibrarySessionActive()) break;
          if (!file) {
            if (await removePendingUploadById(task.id, taskExpectation)) {
              failedCount += 1;
              summaryItems.push({
                taskId: task.id,
                kind: task.kind,
                label: getPendingUploadLabel(task),
                outcome: 'failed',
                message: '本地文件副本缺失，任务已移除。',
              });
            }
            continue;
          }

          const response = await uploadDocument(file, task.id, task.documentPurpose);
          const transitioned = await markPendingFileUploadAsProcessing(task.id, {
            remoteTaskId: response.task_id,
            remoteDocId: response.doc_id,
          }, taskExpectation);
          if (transitioned) {
            processingCount += 1;
            shouldRefreshDocuments = true;
            summaryItems.push({
              taskId: task.id,
              kind: task.kind,
              label: getPendingUploadLabel(task),
              outcome: 'processing',
              message: '已上传，正在解析。',
            });
          }
          continue;
        }

        const remoteTaskId = task.payload.remoteTaskId?.trim();
        if (!remoteTaskId) {
          if (await removePendingUploadById(task.id, taskExpectation)) {
            failedCount += 1;
            summaryItems.push({
              taskId: task.id,
              kind: task.kind,
              label: getPendingUploadLabel(task),
              outcome: 'failed',
              message: '远端任务标识缺失，任务已移除。',
            });
          }
          continue;
        }

        const parseTask = await fetchDocumentParseTask(remoteTaskId);
        if (parseTask.status === 'ready') {
          await removePendingUploadById(task.id, taskExpectation);
          successCount += 1;
          shouldRefreshDocuments = true;
          syncedDocIds.add(parseTask.doc_id);
          completedImports.set(task.id, parseTask.doc_id);
          onReadyImport?.(parseTask.doc_id);
          readyImportListeners.forEach((listener) => listener(parseTask.doc_id));
          summaryItems.push({
            taskId: task.id,
            kind: task.kind,
            label: getPendingUploadLabel(task),
            outcome: 'success',
            message: formatReadyTaskMessage(parseTask),
          });
          continue;
        }

        if (parseTask.status === 'failed') {
          await removePendingUploadById(task.id, taskExpectation);
          failedCount += 1;
          summaryItems.push({
            taskId: task.id,
            kind: task.kind,
            label: getPendingUploadLabel(task),
            outcome: 'failed',
            message: parseTask.error_message || '文件解析失败。',
          });
          continue;
        }

        processingCount += 1;
        summaryItems.push({
          taskId: task.id,
          kind: task.kind,
          label: getPendingUploadLabel(task),
          outcome: 'processing',
          message: '文件仍在解析中，稍后会继续跟进。',
        });
      } catch (error) {
        if (error instanceof LocalUploadStorageError) {
          consecutiveReplayFailures = Math.min(consecutiveReplayFailures + 1, 10);
          const backoffMs = Math.min(
            AUTO_NETWORK_BACKOFF_MS * Math.pow(2, consecutiveReplayFailures),
            MAX_AUTO_NETWORK_BACKOFF_MS,
          );
          enterAutoNetworkBackoff(backoffMs);
          break;
        }
        const message = error instanceof Error ? error.message : 'offline replay failed';
        const shouldRetryLater =
          task.kind === 'link'
            ? shouldQueueLinkImportAsOfflineTask(message)
            : shouldQueueAsOfflineTask(message);
        if (shouldRetryLater) {
          consecutiveReplayFailures = Math.min(consecutiveReplayFailures + 1, 10);
          const backoffMs = Math.min(
            AUTO_NETWORK_BACKOFF_MS * Math.pow(2, consecutiveReplayFailures),
            MAX_AUTO_NETWORK_BACKOFF_MS,
          );
          enterAutoNetworkBackoff(backoffMs);
          break;
        }
        await removePendingUploadById(task.id, taskExpectation);
        failedCount += 1;
        summaryItems.push({
          taskId: task.id,
          kind: task.kind,
          label: getPendingUploadLabel(task),
          outcome: 'failed',
          message:
            task.kind === 'file'
              ? explainUploadError(message)
              : task.kind === 'link'
                ? explainLinkImportError(message)
                : explainDocumentsError(message),
        });
      }
    }
  } finally {
    window.clearInterval(leaseTimer);
    await releaseUploadReplayLease(leaseOwner);
    replayInFlight = false;
  }

  refreshPendingUploadCount();
  if (successCount > 0) {
    consecutiveReplayFailures = 0;
  }
  if (shouldRefreshDocuments) {
    markDocumentsFetchedNow();
    await fetchDocuments({ silent: true });
    clearAutoNetworkBackoff();
  }
  if (syncedDocIds.size > 0) {
    onSyncedDocIds?.(Array.from(syncedDocIds));
  }
  for (const [taskId, docId] of completedImports) {
    window.dispatchEvent(new CustomEvent('pagesail:import-ready', { detail: { taskId, docId } }));
  }
  if (summaryItems.length > 0) {
    const summary: ReplaySummary = {
      updatedAt: new Date().toISOString(),
      successCount,
      failedCount,
      processingCount,
      items: summaryItems,
    };
    emitReplaySummary(summary);
    onSummary?.(summary);
    return summary;
  }
  return null;
};

export const __resetUploadReplayRunnerForTests = (): void => {
  autoNetworkBackoffUntil = 0;
  consecutiveReplayFailures = 0;
  lastFetchDocumentsCall = 0;
  replayInFlight = false;
  replaySummaryListeners.clear();
  readyImportListeners.clear();
};
