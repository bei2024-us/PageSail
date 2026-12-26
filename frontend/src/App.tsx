import { classic } from './lib/quietMode';
import { useMemo, useState, useEffect, useLayoutEffect, useRef, useCallback, startTransition, addTransitionType, ViewTransition, lazy, Suspense } from 'react';
import { TabletSidebar } from './components/TabletSidebar';
import { AboutDialog } from './components/AboutDialog';
import { ShareInbox } from './components/ShareInbox';
import {
  cleanupTempReadingSession,
  dispatchHandoffShareText,
  OPEN_QUICK_LOOKUP_EVENT,
  OPEN_READ_LATER_INBOX_EVENT,
  OPEN_TEMP_READING_EVENT,
  setActiveTempReadingOpenMode,
  type QuickLookupPayload,
  type TempReadingSession,
} from './lib/tempReadingBridge';
import { readHiddenDocumentIds } from './offline/hiddenDocuments';
import { getOrCreateDeviceUUID } from './utils/device';
import { deleteDocumentTranslations } from './api/translations';
import { flushPendingDocumentTranslationDeletes } from './offline/translationCache';
import { isPassiveCloudBlocked, setOutboundPolicyState, subscribeOutboundPolicy } from './lib/outboundPolicy';
import Home from './pages/Home';
import { useAppStore } from './store/useAppStore';
import { fetchHealth } from './api/system';
import { hydrateCachedDocumentsFromIndexedDb } from './offline/documentRepository';
import { hydrateLocalVectorStoreFromIndexedDb } from './offline/vectorStore';
import {
  applyNavigationTransition,
  getBackTarget,
  getRootNavState,
  getViewNavState,
  isReadVerseNavState,
  isHomeView,
  type AppView,
} from './lib/navigation';

const TempReadingWorkbench = lazy(() => import('./components/TempReadingWorkbench'));
const ReadLaterInbox = lazy(() => import('./components/ReadLaterInbox'));
const QuickLookupSheet = lazy(() => import('./components/QuickLookupSheet'));
const sessionKey = (session: TempReadingSession) =>
  `${session.openMode}:${session.sessionId}:${session.nativeId ?? ''}`;

const loadReader = () => import('./pages/Reader');
const LazyReader = lazy(loadReader);
const Player = lazy(() => import('./pages/Player'));
const InsightTree = lazy(() => import('./pages/InsightTree'));
const MindSyncArchive = lazy(() => import('./pages/MindSyncArchive'));
const VectorRestoreCenter = lazy(() => import('./pages/VectorRestoreCenter'));
const ResourceManagement = lazy(() => import('./pages/ResourceManagement'));
const AudioResourceManagement = lazy(() => import('./pages/AudioResourceManagement'));
const Settings = lazy(() => import('./pages/Settings'));

const routeClasses = {
  default: 'none',
  'nav-forward': 'nav-forward',
  'nav-back': 'nav-back',
} as const;

function RouteFallback() {
  return (
    <div className="min-h-screen bg-slate-50 px-5 py-6 text-slate-500 dark:bg-slate-950 dark:text-slate-400">
      <div className="mx-auto h-2 w-24 rounded-full bg-slate-200 dark:bg-slate-800" />
    </div>
  );
}

export default function App() {
  const [currentView, setCurrentView] = useState<AppView>('home');
  const {
    theme,
    documents,
    audioUrl,
    isPlaying,
    currentTime,
    handleAudioEnded,
    syncTime,
    setDuration,
    setDrawerOpen,
    isDrawerOpen,
    pausePlayback,
    setAudioError,
    currentAudioKind,
    setCurrentReadingDocument,
    ensureDocumentDetail,
  } = useAppStore();
  const [tempSession, setTempSession] = useState<TempReadingSession | null>(null);
  const [isReadLaterOpen, setIsReadLaterOpen] = useState(false);
  const [quickLookup, setQuickLookup] = useState<QuickLookupPayload | null>(null);
  const activeSession = useRef<TempReadingSession | null>(null);
  const visibleDocuments = useMemo(() => {
    if (!tempSession && !quickLookup) return [];
    const device = getOrCreateDeviceUUID();
    const hidden = new Set(readHiddenDocumentIds());
    return documents.filter(doc => doc.device_uuid === device && !hidden.has(doc.id));
  }, [documents, tempSession, quickLookup]);

  // Update synchronously: multiple shares can arrive before React commits a render.
  const replaceSession = useCallback((next: TempReadingSession | null) => {
    const prev = activeSession.current;
    activeSession.current = next;
    setActiveTempReadingOpenMode(next?.openMode ?? 'library');
    const sameNativeCopy = prev?.nativeId && prev.nativeId === next?.nativeId
      && prev.nativeStorage === next.nativeStorage;
    if (prev && prev !== next && !sameNativeCopy) {
      void cleanupTempReadingSession(prev);
    }
    setTempSession(next);
    setIsReadLaterOpen(false);
  }, []);

  useLayoutEffect(() => {
    const onOpenTemp = (event: Event) => {
      const detail = (event as CustomEvent<TempReadingSession>).detail;
      if (detail) replaceSession(detail);
    };
    const onOpenInbox = () => setIsReadLaterOpen(true);
    const onOpenQuickLookup = (event: Event) => {
      const detail = (event as CustomEvent<QuickLookupPayload>).detail;
      if (detail?.text?.trim()) {
        setQuickLookup({ ...detail, text: detail.text.trim() });
      }
    };
    window.addEventListener(OPEN_TEMP_READING_EVENT, onOpenTemp);
    window.addEventListener(OPEN_READ_LATER_INBOX_EVENT, onOpenInbox);
    window.addEventListener(OPEN_QUICK_LOOKUP_EVENT, onOpenQuickLookup);
    return () => {
      window.removeEventListener(OPEN_TEMP_READING_EVENT, onOpenTemp);
      window.removeEventListener(OPEN_READ_LATER_INBOX_EVENT, onOpenInbox);
      window.removeEventListener(OPEN_QUICK_LOOKUP_EVENT, onOpenQuickLookup);
      void cleanupTempReadingSession(activeSession.current);
      activeSession.current = null;
      setActiveTempReadingOpenMode('library');
    };
  }, [replaceSession]);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [aboutOpen, setAboutOpen] = useState(false);
  const showAbout = (open: boolean) => {
    if (open && !aboutOpen) {
      window.history.pushState({ ...window.history.state, about: true }, '');
      setAboutOpen(true);
    } else if (!open) {
      setAboutOpen(false);
      if (window.history.state?.about) window.history.back();
    }
  };
  const audioRef = useRef<HTMLAudioElement>(null);
  const playbackRate = useAppStore(s => s.ttsPreferences.playbackRate);
  useEffect(() => {
    const audio = audioRef.current;
    if (audio) {
      audio.defaultPlaybackRate = playbackRate;
      audio.playbackRate = playbackRate;
      audio.preservesPitch = true;
    }
  }, [playbackRate, audioUrl]);
  const currentViewRef = useRef<AppView>('home');
  const navTransitionRef = useRef<Promise<void>>(Promise.resolve());
  const mountedRef = useRef(false);
  const backFallbackTimerRef = useRef<number | null>(null);
  const backInFlightRef = useRef(false);

  useLayoutEffect(() => {
    currentViewRef.current = currentView;
  }, [currentView]);

  useEffect(() => {
    setOutboundPolicyState({ activeView: currentView, openMode: tempSession?.openMode ?? 'library' });
  }, [currentView, tempSession?.openMode]);

  useEffect(() => {
    if (theme === 'dark') {
      document.documentElement.classList.add('dark');
    } else {
      document.documentElement.classList.remove('dark');
    }
  }, [theme]);

  useEffect(() => {
    if (audioRef.current) {
      if (isPlaying) {
        const playingUrl = audioUrl;
        audioRef.current.play().catch(() => {
          if (useAppStore.getState().audioUrl === playingUrl) {
            setAudioError('音频播放失败，请检查网络或重新下载后重试');
          }
        });
      } else {
        audioRef.current.pause();
      }
    }
  }, [isPlaying, audioUrl, setAudioError]);

  useEffect(() => {
    if (audioRef.current) {
      if (Math.abs(audioRef.current.currentTime - currentTime) > 0.5) {
        audioRef.current.currentTime = currentTime;
      }
    }
  }, [currentTime]);

  useEffect(() => {
    fetchHealth().catch((error) => {
      console.error('[System] Health check request failed', error);
    });
  }, []);

  useEffect(() => {
    const syncPendingDeletes = () => {
      if (isPassiveCloudBlocked()) return;
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        return;
      }
      void flushPendingDocumentTranslationDeletes(
        (docId, targetLang) => deleteDocumentTranslations(docId, targetLang),
        { deviceUuid: getOrCreateDeviceUUID(), isOnline: true },
      );
    };
    syncPendingDeletes();
    window.addEventListener('online', syncPendingDeletes);
    const unsubscribe = subscribeOutboundPolicy((_next, previous) => {
      if ((previous.openMode !== 'library' || (previous.activeView === 'reader' && previous.readingMode === 'immersive')) && !isPassiveCloudBlocked() && navigator.onLine) syncPendingDeletes();
    });
    return () => {
      unsubscribe();
      window.removeEventListener('online', syncPendingDeletes);
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    void import('./lib/ragQaHooks')
      .then(({ installRagQaHooks }) => {
        if (!cancelled) {
          installRagQaHooks();
        }
      })
      .catch((error) => {
        console.warn('[RAG QA] Failed to install dev hooks', error);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const documents = await hydrateCachedDocumentsFromIndexedDb().catch(() => []);
      await hydrateLocalVectorStoreFromIndexedDb().catch(() => null);
      if (cancelled || documents.length === 0) {
        return;
      }
      const state = useAppStore.getState();
      if (state.documents.length === 0 || state.isUsingOfflineDocuments) {
        state.hydrateDocumentsFromCache({ markOffline: true });
      }
    })();

    return () => {
      cancelled = true;
    };
  }, []);

  const handleTimeUpdate = () => {
    if (audioRef.current) {
      syncTime(audioRef.current.currentTime);
    }
  };

  const handleLoadedMetadata = () => {
    if (audioRef.current) {
      setDuration(audioRef.current.duration);
    }
  };

  const runTransition = useCallback((task: () => Promise<void>) => {
    navTransitionRef.current = navTransitionRef.current.then(task).catch((error) => {
      console.error('[Navigation] transition failed', error);
    });
    return navTransitionRef.current;
  }, []);

  const libraryScroll = useRef<number | null>(null);
  const readerOrigin = useRef<AppView | null>(null);
  useLayoutEffect(() => {
    if (currentView === 'home' && libraryScroll.current !== null) {
      window.scrollTo(0, libraryScroll.current);
      libraryScroll.current = null;
    }
  }, [currentView]);

  const loadedReader = useRef<typeof import('./pages/Reader').default | null>(null);
  const Reader = loadedReader.current ?? LazyReader;
  const routeIntent = useRef(0);
  const showView = useCallback(async (to: AppView, direction: 'nav-forward' | 'nav-back') => {
    const intent = ++routeIntent.current;
    if (to === 'reader') loadedReader.current = (await loadReader()).default;
    if (intent !== routeIntent.current) return;
    startTransition(() => {
      addTransitionType(direction);
      setCurrentView(to);
    });
  }, []);

  const navigateTo = useCallback((nextView: AppView) => {
    const from = currentViewRef.current;
    if (from === nextView) {
      return;
    }

    // A subtitle jump reopens the reader already beneath the player.
    const entry = window.history.state;
    if (from === 'player' && nextView === 'reader' && entry?.from === 'reader') {
      window.history.back();
      return;
    }
    if (nextView === 'reader') {
      readerOrigin.current = from === 'player' ? entry?.from ?? 'home' : from;
      if (from === 'home') libraryScroll.current = window.scrollY;
    }
    if (typeof window !== 'undefined') {
      if (isHomeView(nextView)) {
        window.history.replaceState(getRootNavState(), '');
      } else if (from === 'player' && nextView === 'reader') {
        window.history.replaceState(getViewNavState(nextView, entry?.from), '');
      } else {
        window.history.pushState(getViewNavState(nextView, from), '');
      }
    }

    const goingBack = isHomeView(nextView) || (from === 'player' && nextView === 'reader');
    void showView(nextView, goingBack ? 'nav-back' : 'nav-forward');
  }, [showView]);

  const backToTarget = useCallback((from: AppView, target: AppView, reason: 'history' | 'button' | 'fallback') => {
    return runTransition(async () => {
      if (from === 'reader') {
        const reader = document.querySelector<HTMLElement>('.reader-page');
        if (reader) reader.dataset.leaving = 'true';
      }
      await applyNavigationTransition({ from, to: target, reason });
      await showView(target, 'nav-back');
      if (typeof window !== 'undefined' && reason !== 'history') {
        if (isHomeView(target)) {
          window.history.replaceState(getRootNavState(), '');
        } else {
          window.history.pushState(getViewNavState(target), '');
        }
      }
    });
  }, [runTransition, showView]);

  const requestBack = useCallback(() => {
    // Priority 1: close any open drawer/overlay before navigating back.
    if (useAppStore.getState().isDrawerOpen) {
      setDrawerOpen(false);
      return;
    }

    const from = currentViewRef.current;
    const target = getBackTarget(from, useAppStore.getState().currentAudioKind);
    if (!target) {
      return;
    }

    // Prevent rapid re-entry while a previous transition is still in flight.
    if (backInFlightRef.current) {
      return;
    }
    backInFlightRef.current = true;
    const clearInFlight = () => {
      backInFlightRef.current = false;
    };

    if (typeof window !== 'undefined' && window.history.length > 1) {
      window.history.back();
      if (backFallbackTimerRef.current !== null) {
        window.clearTimeout(backFallbackTimerRef.current);
      }
      backFallbackTimerRef.current = window.setTimeout(() => {
        backFallbackTimerRef.current = null;
        clearInFlight();
        if (currentViewRef.current === from) {
          void backToTarget(from, target, 'fallback');
        }
      }, 250);
      // If popstate fires before the timeout, clearInFlight is called in handlePopState.
      return;
    }

    void backToTarget(from, target, 'fallback').finally(clearInFlight);
  }, [backToTarget, setDrawerOpen]);

  useEffect(() => {
    if (mountedRef.current) {
      return;
    }
    mountedRef.current = true;
    if (typeof window !== 'undefined') {
      // The reader and library share the window scroller and restore their own positions.
      window.history.scrollRestoration = 'manual';
      window.history.replaceState(getRootNavState(), '');
    }
  }, []);

  useEffect(() => {
    const handlePopState = (event: PopStateEvent) => {
      setAboutOpen(false);
      // Clear both the fallback timer and the in-flight guard on genuine popstate.
      if (backFallbackTimerRef.current !== null) {
        window.clearTimeout(backFallbackTimerRef.current);
        backFallbackTimerRef.current = null;
      }
      backInFlightRef.current = false;

      const from = currentViewRef.current;
      const navState = isReadVerseNavState(event.state) ? event.state : getRootNavState();
      const target =
        navState.kind === 'root'
          ? 'home'
          : navState.view;

      if (from === target) {
        routeIntent.current++;
        // Supersede a pending lazy route even if its transition hasn't committed yet.
        setCurrentView(target);
        return;
      }

      const fallbackTarget = getBackTarget(from, useAppStore.getState().currentAudioKind);
      const resolvedTarget = target ?? fallbackTarget;
      if (!resolvedTarget) {
        return;
      }

      void backToTarget(from, resolvedTarget, 'history');
    };

    window.addEventListener('popstate', handlePopState);
    return () => {
      window.removeEventListener('popstate', handlePopState);
      if (backFallbackTimerRef.current !== null) {
        window.clearTimeout(backFallbackTimerRef.current);
        backFallbackTimerRef.current = null;
      }
    };
  }, [backToTarget]);

  useEffect(() => {
    if (currentView === 'home') {
      setDrawerOpen(false);
    }
  }, [currentView, setDrawerOpen]);

  useEffect(() => {
    if (currentAudioKind === 'mind_sync' && currentView !== 'player' && isPlaying) {
      pausePlayback();
    }
  }, [currentView, isPlaying, pausePlayback, currentAudioKind]);

  return (
    <>
      <div className="relative z-[202]">
        <ShareInbox onRead={doc => {
          setCurrentReadingDocument(doc);
          navigateTo('reader');
        }} />
      </div>
      <Suspense fallback={null}>
        {isReadLaterOpen && (
          <ReadLaterInbox
            dark={theme === 'dark'}
            onClose={() => setIsReadLaterOpen(false)}
            onOpenSession={replaceSession}
          />
        )}
        {tempSession && (
          <TempReadingWorkbench
            key={sessionKey(tempSession)}
            session={tempSession}
            docs={visibleDocuments}
            dark={theme === 'dark'}
            onClose={() => replaceSession(null)}
          />
        )}
        {quickLookup && (
          <QuickLookupSheet
            payload={quickLookup}
            docs={visibleDocuments}
            dark={theme === 'dark'}
            onClose={() => setQuickLookup(null)}
            onOpenDocument={(doc) => {
              setQuickLookup(null);
              void ensureDocumentDetail(doc)
                .then((detailedDocument) => {
                  if (!detailedDocument) return;
                  setCurrentReadingDocument(detailedDocument);
                  navigateTo('reader');
                })
                .catch((error) => {
                  console.warn('[App] ensureDocumentDetail failed in QuickLookupSheet', error);
                });
            }}
            onSaveAsLibraryNote={(text) => {
              setQuickLookup(null);
              dispatchHandoffShareText(text);
            }}
          />
        )}
      </Suspense>
      {audioUrl && (
        <audio
          ref={audioRef}
          src={audioUrl}
          onEnded={handleAudioEnded}
          onTimeUpdate={handleTimeUpdate}
          onLoadedMetadata={handleLoadedMetadata}
          onError={() => setAudioError('音频文件无法播放，请检查网络或重新下载后重试')}
          className="hidden"
        />
      )}
      {(classic || currentView !== 'home') && !['reader', 'player', 'tree'].includes(currentView) && <TabletSidebar collapsed={sidebarCollapsed} onCollapse={setSidebarCollapsed} view={currentView} navigate={navigateTo} about={() => showAbout(true)} />}
      <div className="page-content" data-fallback-motion={typeof document === 'undefined' || typeof document.startViewTransition !== 'function'} data-view={currentView}>
        {(currentView === 'home' || (currentView === 'reader' && readerOrigin.current === 'home')) && (
          <ViewTransition default="none" enter={routeClasses} exit={routeClasses}>
            <Home active={currentView === 'home'} onNavigate={navigateTo} isAboutOpen={aboutOpen} setIsAboutOpen={showAbout} />
          </ViewTransition>
        )}
        <Suspense fallback={<RouteFallback />}>
          {currentView === 'reader' && (
            <ViewTransition default="none" enter={routeClasses} exit={routeClasses}>
              <Reader onNavigate={navigateTo} onBack={requestBack} />
            </ViewTransition>
          )}
          {currentView === 'player' && (
            <ViewTransition default="none" enter={routeClasses} exit={routeClasses}>
              <Player onNavigate={navigateTo} onBack={requestBack} />
            </ViewTransition>
          )}
          {currentView === 'tree' && (
            <ViewTransition default="none" enter={routeClasses} exit={routeClasses}>
              <InsightTree
                onBack={requestBack}
                onOpenDocument={(doc) => {
                  void ensureDocumentDetail(doc).then((detailedDocument) => {
                    if (!detailedDocument) {
                      return;
                    }
                    setCurrentReadingDocument(detailedDocument);
                    navigateTo('reader');
                  }).catch((error) => {
                    console.warn('[App] ensureDocumentDetail failed in onOpenDocument', error);
                  });
                }}
              />
            </ViewTransition>
          )}
          {currentView === 'archive' && (
            <ViewTransition default="none" enter={routeClasses} exit={routeClasses}>
              <MindSyncArchive onNavigate={navigateTo} onBack={requestBack} />
            </ViewTransition>
          )}
          {currentView === 'restore' && (
            <ViewTransition default="none" enter={routeClasses} exit={routeClasses}>
              <VectorRestoreCenter onBack={requestBack} />
            </ViewTransition>
          )}
          {currentView === 'resources' && (
            <ViewTransition default="none" enter={routeClasses} exit={routeClasses}>
              <ResourceManagement onNavigate={navigateTo} onBack={requestBack} />
            </ViewTransition>
          )}
          {currentView === 'audio-resources' && (
            <ViewTransition default="none" enter={routeClasses} exit={routeClasses}>
              <AudioResourceManagement onBack={requestBack} />
            </ViewTransition>
          )}
          {currentView === 'settings' && (
            <ViewTransition default="none" enter={routeClasses} exit={routeClasses}>
              <Settings onBack={requestBack} />
            </ViewTransition>
          )}
        </Suspense>
        <AboutDialog open={aboutOpen} isDarkMode={theme === 'dark'} onClose={() => showAbout(false)} />
      </div>
    </>
  );
}
