import { memo, useEffect, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import type { AppView } from '../lib/navigation';
import { isPassiveCloudBlocked, subscribeOutboundPolicy } from '../lib/outboundPolicy';
import { isNonLibrarySessionActive, subscribeActiveTempReadingOpenMode } from '../lib/tempReadingBridge';
import { queuePendingVectorSync } from '../offline/pendingVectorSync';
import { readPendingUploadsForReplay } from '../offline/uploadQueue';
import {
  canAttemptAutoNetwork,
  clearAutoNetworkBackoff,
  runUploadQueueReplay,
  shouldAttemptSilentDocumentFetch,
} from '../offline/uploadReplayRunner';
import { useAppStore } from '../store/useAppStore';

export const UploadQueueBridge = memo(function UploadQueueBridge({
  currentView,
  onSyncedDocIds,
}: {
  currentView: AppView;
  onSyncedDocIds?: (docIds: string[]) => void;
}) {
  const [outboundPolicyRevision, setOutboundPolicyRevision] = useState(0);
  useEffect(() => subscribeOutboundPolicy(() => setOutboundPolicyRevision((value) => value + 1)), []);

  const {
    pendingUploadCount,
    isUsingOfflineDocuments,
    documentsError,
    initialFetchDeferred,
    fetchDocuments,
    refreshPendingUploadCount,
  } = useAppStore(
    useShallow((state) => ({
      pendingUploadCount: state.pendingUploadCount,
      isUsingOfflineDocuments: state.isUsingOfflineDocuments,
      documentsError: state.documentsError,
      initialFetchDeferred: state.initialFetchDeferred,
      fetchDocuments: state.fetchDocuments,
      refreshPendingUploadCount: state.refreshPendingUploadCount,
    })),
  );

  useEffect(() => {
    const canReplayNow = () => !isPassiveCloudBlocked() && !isNonLibrarySessionActive();
    const handleSyncedDocIds = (docIds: string[]) => {
      queuePendingVectorSync(docIds);
      onSyncedDocIds?.(docIds);
    };
    const replay = () =>
      runUploadQueueReplay({
        force: false,
        isActive: canReplayNow,
        fetchDocuments,
        refreshPendingUploadCount,
        onSyncedDocIds: handleSyncedDocIds,
      });

    if (canReplayNow() && navigator.onLine) {
      void replay();
    }

    let resumeTimer: number | undefined;
    const unsubscribeMode = subscribeActiveTempReadingOpenMode((mode) => {
      window.clearTimeout(resumeTimer);
      if (mode === 'library' && canReplayNow() && navigator.onLine) {
        resumeTimer = window.setTimeout(() => {
          void readPendingUploadsForReplay().then((tasks) => {
            if (tasks.length > 0) void replay();
          });
        }, 0);
      }
    });

    const triggerReplay = () => {
      if (!canReplayNow() || !canAttemptAutoNetwork()) {
        return;
      }

      if (typeof navigator !== 'undefined' && navigator.onLine) {
        clearAutoNetworkBackoff();
      }

      const state = useAppStore.getState();
      if (
        (state.isUsingOfflineDocuments || Boolean(state.documentsError) || state.initialFetchDeferred) &&
        shouldAttemptSilentDocumentFetch()
      ) {
        void fetchDocuments({ silent: true });
      }

      void replay();
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        triggerReplay();
      }
    };

    window.addEventListener('online', triggerReplay);
    window.addEventListener('focus', triggerReplay);
    window.addEventListener('pagesail:flush-pending-uploads', triggerReplay);
    document.addEventListener('visibilitychange', handleVisibilityChange);

    const timer = window.setInterval(() => {
      if (pendingUploadCount > 0 || isUsingOfflineDocuments || Boolean(documentsError) || initialFetchDeferred) {
        triggerReplay();
      }
    }, 8000);

    return () => {
      unsubscribeMode();
      window.clearTimeout(resumeTimer);
      window.removeEventListener('online', triggerReplay);
      window.removeEventListener('focus', triggerReplay);
      window.removeEventListener('pagesail:flush-pending-uploads', triggerReplay);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.clearInterval(timer);
    };
  }, [
    currentView,
    outboundPolicyRevision,
    pendingUploadCount,
    isUsingOfflineDocuments,
    documentsError,
    initialFetchDeferred,
    fetchDocuments,
    refreshPendingUploadCount,
    onSyncedDocIds,
  ]);

  return null;
});
