import { useCallback, useEffect, useState } from 'react';
import { deleteDocument, updateDocumentTitle } from '../api/documents';
import { deleteDocumentFromCloud, removeDocumentFromThisDevice } from '../lib/documentResourceActions';
import { removeCachedAudio } from '../offline/audioCache';
import { removeCachedDocumentById } from '../offline/documentRepository';
import { hideDocumentLocally, readHiddenDocumentIds, restoreDocumentLocally } from '../offline/hiddenDocuments';
import { clearPendingVectorSyncForDocs } from '../offline/pendingVectorSync';
import { removeReaderAnnotationsByDoc } from '../offline/readerAnnotations';
import { removeReadingProgress } from '../offline/readingProgress';
import { clearDocumentTranslationCache } from '../offline/translationCache';
import { canAttemptAutoNetwork, enterAutoNetworkBackoff } from '../offline/uploadReplayRunner';
import { restoreVectorDocs } from '../offline/vectorRestoreCenter';
import { ensureLocalVectorStoreHydrated, removeVectorDocsByIds } from '../offline/vectorStore';
import { syncAllVectorDeltaPages } from '../offline/vectorSyncRunner';
import { useAppStore } from '../store/useAppStore';
import type { DocumentItem } from '../types/document';

export type LocalRemoveNotice = {
  docId: string;
  title: string;
  remoteDeleted: boolean;
};

export function useHomeDocumentActions({
  currentReadingDocument,
  currentAudioKind,
  currentAudioDocumentId,
  fetchDocuments,
  setCurrentReadingDocument,
  clearReaderQaHistory,
  clearAudio,
  refreshVectorOverview,
  startBackgroundEmbeddingBackfillIfReady,
}: {
  currentReadingDocument: DocumentItem | null;
  currentAudioKind: string | null;
  currentAudioDocumentId: string | null;
  fetchDocuments: (options?: { silent?: boolean }) => Promise<unknown>;
  setCurrentReadingDocument: (doc: DocumentItem | null) => void;
  clearReaderQaHistory: (docId: string) => void;
  clearAudio: () => void;
  refreshVectorOverview: () => void;
  startBackgroundEmbeddingBackfillIfReady: () => boolean;
}) {
  const [hiddenDocumentIds, setHiddenDocumentIds] = useState<string[]>(() => readHiddenDocumentIds());
  const [manageAnchor, setManageAnchor] = useState<DOMRect | null>(null);
  const [managedDocument, setManagedDocument] = useState<DocumentItem | null>(null);
  const [renameDraftTitle, setRenameDraftTitle] = useState('');
  const [isRenamingTitle, setIsRenamingTitle] = useState(false);
  const [renameTitleMessage, setRenameTitleMessage] = useState<string | null>(null);
  const [documentActionMessage, setDocumentActionMessage] = useState<string | null>(null);
  const [isDocumentActionLoading, setIsDocumentActionLoading] = useState(false);
  const [localRemoveNotice, setLocalRemoveNotice] = useState<LocalRemoveNotice | null>(null);

  useEffect(() => {
    setRenameDraftTitle(managedDocument?.title ?? '');
    setRenameTitleMessage(null);
    setDocumentActionMessage(null);
  }, [managedDocument?.id]);

  const clearLocalDocumentResources = useCallback(async (document: DocumentItem) => {
    const docId = document.id;
    await ensureLocalVectorStoreHydrated();
    removeCachedDocumentById(docId);
    useAppStore.setState((state) => ({
      documents: state.documents.filter((item) => item.id !== docId),
    }));
    removeVectorDocsByIds([docId]);
    restoreVectorDocs([docId]);
    clearReaderQaHistory(docId);
    clearDocumentTranslationCache(docId);

    try {
      for (const key of [docId, 'tts-cloud:' + docId, 'tts-mock:' + docId]) {
        await removeCachedAudio('document', key);
      }
    } catch {
      // Local cache cleanup should not block hiding the document from this device.
    }

    if (currentAudioKind === 'document' && currentAudioDocumentId === docId) {
      clearAudio();
    }
    if (currentReadingDocument?.id === docId) {
      setCurrentReadingDocument(null);
    }
    refreshVectorOverview();
  }, [clearAudio, clearReaderQaHistory, currentAudioDocumentId, currentAudioKind, currentReadingDocument?.id, refreshVectorOverview, setCurrentReadingDocument]);

  const handleRenameManagedDocument = async () => {
    if (!managedDocument || isRenamingTitle) return;
    const nextTitle = renameDraftTitle.trim();
    if (!nextTitle) {
      setRenameTitleMessage('标题不能为空。');
      return;
    }
    if (nextTitle === managedDocument.title) {
      setRenameTitleMessage('标题没有变化。');
      return;
    }
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      setRenameTitleMessage('当前离线，修改标题需要联网同步云端与本地向量。');
      return;
    }

    const docId = managedDocument.id;
    setIsRenamingTitle(true);
    setRenameTitleMessage(null);
    try {
      const result = await updateDocumentTitle(docId, nextTitle);
      let vectorNote = '';
      let cacheRefreshed = true;
      try {
        await fetchDocuments({ silent: true });
      } catch {
        cacheRefreshed = false;
        vectorNote = '；但本机刷新失败，本地可能仍显示旧标题，请联网后重试';
      }
      if (
        cacheRefreshed &&
        (result.vector_followup === 'title_synced' || result.vector_followup === 'revectorized')
      ) {
        try {
          const titleSync = await syncAllVectorDeltaPages({ docIds: [docId], excludedDocIds: [] });
          refreshVectorOverview();
          const queuedBackfill = titleSync.syncedCount > 0 && startBackgroundEmbeddingBackfillIfReady();
          vectorNote =
            titleSync.syncedCount > 0
              ? `，并已刷新 ${titleSync.syncedCount} 个本地向量块的标题${
                  queuedBackfill ? '，端侧语义向量将在后台增量回填' : ''
                }`
              : '';
        } catch {
          vectorNote = '；本地向量标题刷新失败，可稍后在资源管理重试';
        }
      } else if (result.vector_followup === 'failed') {
        vectorNote = '；云端向量重建失败，可稍后重试向量化';
      }
      setManagedDocument({ ...managedDocument, title: result.title });
      if (currentReadingDocument?.id === docId) {
        setCurrentReadingDocument({ ...currentReadingDocument, title: result.title });
      }
      setRenameTitleMessage(`标题已更新为《${result.title}》${vectorNote}。`);
    } catch {
      setRenameTitleMessage('修改标题失败，请检查网络后重试。');
    } finally {
      setIsRenamingTitle(false);
    }
  };

  const handleLocalRemoveDocument = async (document: DocumentItem) => {
    if (isDocumentActionLoading) return;
    setIsDocumentActionLoading(true);
    try {
      const notice = await removeDocumentFromThisDevice(document, {
        hideDocumentLocally,
        readHiddenDocumentIds,
        setHiddenDocumentIds,
        clearLocalDocumentResources,
      });
      setManagedDocument(null);
      setLocalRemoveNotice(notice);
    } finally {
      setIsDocumentActionLoading(false);
    }
  };

  const handleRemoteDeleteDocument = async (document: DocumentItem) => {
    if (isDocumentActionLoading) return;
    setIsDocumentActionLoading(true);
    try {
      const result = await deleteDocumentFromCloud(document, {
        deleteRemoteDocument: deleteDocument,
        restoreDocumentLocally,
        readHiddenDocumentIds,
        setHiddenDocumentIds,
        clearLocalDocumentResources: async (deletedDocument) => {
          await clearLocalDocumentResources(deletedDocument);
          removeReadingProgress(deletedDocument.id);
          removeReaderAnnotationsByDoc(deletedDocument.id);
          clearPendingVectorSyncForDocs([deletedDocument.id]);
        },
        fetchDocumentsSilently: () => fetchDocuments({ silent: true }),
        enterAutoNetworkBackoff,
      });
      if (result.errorMessage) {
        setDocumentActionMessage(result.errorMessage);
        return;
      }
      if (result.notice) {
        setManagedDocument(null);
        setLocalRemoveNotice(result.notice);
      }
    } finally {
      setIsDocumentActionLoading(false);
    }
  };

  const handleBatchDeleteDocuments = async (
    targetDocs: DocumentItem[],
    mode: 'cloud' | 'local',
    onProgress?: (done: number, total: number) => void,
  ): Promise<{ succeededIds: string[]; failed: number }> => {
    const succeededIds: string[] = [];
    let failed = 0;
    const total = targetDocs.length;
    setIsDocumentActionLoading(true);
    try {
      for (let i = 0; i < total; i += 1) {
        const doc = targetDocs[i];
        try {
          if (mode === 'local') {
            await removeDocumentFromThisDevice(doc, {
              hideDocumentLocally,
              readHiddenDocumentIds,
              setHiddenDocumentIds,
              clearLocalDocumentResources,
            });
            succeededIds.push(doc.id);
          } else {
            const result = await deleteDocumentFromCloud(doc, {
              deleteRemoteDocument: deleteDocument,
              restoreDocumentLocally,
              readHiddenDocumentIds,
              setHiddenDocumentIds,
              clearLocalDocumentResources: async (deletedDocument) => {
                await clearLocalDocumentResources(deletedDocument);
                removeReadingProgress(deletedDocument.id);
                removeReaderAnnotationsByDoc(deletedDocument.id);
                clearPendingVectorSyncForDocs([deletedDocument.id]);
              },
              fetchDocumentsSilently: async () => {},
              enterAutoNetworkBackoff,
            });
            if (result.errorMessage) failed += 1;
            else succeededIds.push(doc.id);
          }
        } catch {
          failed += 1;
        }
        onProgress?.(i + 1, total);
      }
      if (mode === 'cloud' && succeededIds.length > 0 && canAttemptAutoNetwork()) {
        try {
          await fetchDocuments({ silent: true });
        } catch {
          // keep current view hydrated
        }
      }
      return { succeededIds, failed };
    } finally {
      setIsDocumentActionLoading(false);
    }
  };

  const handleRestoreLocalDocument = async (docId: string) => {
    restoreDocumentLocally(docId);
    setHiddenDocumentIds(readHiddenDocumentIds());
    setManagedDocument(null);
    setLocalRemoveNotice(null);
    if (canAttemptAutoNetwork()) {
      try {
        await fetchDocuments({ silent: true });
      } catch {
        // fetchDocuments falls back to cache when possible.
      }
    }
  };

  return {
    hiddenDocumentIds,
    setHiddenDocumentIds,
    manageAnchor,
    setManageAnchor,
    managedDocument,
    setManagedDocument,
    renameDraftTitle,
    setRenameDraftTitle,
    isRenamingTitle,
    renameTitleMessage,
    documentActionMessage,
    isDocumentActionLoading,
    localRemoveNotice,
    setLocalRemoveNotice,
    handleRenameManagedDocument,
    handleLocalRemoveDocument,
    handleRemoteDeleteDocument,
    handleBatchDeleteDocuments,
    handleRestoreLocalDocument,
  };
}
