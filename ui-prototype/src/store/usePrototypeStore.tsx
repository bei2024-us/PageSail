import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import { ARTWORK_PATHS } from '../data/artworks';
import {
  INITIAL_ANNOTATIONS,
  INITIAL_CHECKLIST,
  INITIAL_DOCUMENTS,
  INITIAL_FOLDERS,
  INITIAL_MINDSYNC_ARCHIVES,
  INITIAL_PODCAST_TRACKS,
  INITIAL_RAG_CLUES,
  INITIAL_READ_LATER,
  INITIAL_TERMS,
  INITIAL_VECTOR_DOCS,
} from '../data/mockWorkspace';
import type {
  ActionChecklistItem,
  AestheticId,
  AppRoute,
  ArtworkSetId,
  ArtworkSlotId,
  ByokConfig,
  ConfirmedTermEntry,
  DocumentItem,
  DocumentPurpose,
  ExploreTab,
  FolderItem,
  HandwrittenCard,
  InspectorTab,
  LocalAnnotation,
  LocalVectorDocEntry,
  MindSyncArchiveItem,
  PodcastTrack,
  QaDepth,
  QaMessage,
  QaScope,
  RagClueItem,
  ReaderViewMode,
  ReadingMode,
  ReadLaterFile,
  ResourceTab,
  TextFoldLevel,
  ThemeMode,
  TranslationMode,
} from '../types/models';

export interface ActiveOverlayState {
  searchOpen: boolean;
  terminologyOpen: boolean;
  captureOpen: boolean;
  captureTab: 'paste' | 'file' | 'link' | 'note' | 'voice';
  externalShareOpen: boolean;
  quickLookupText: string | null;
  duplicateDialogOpen: boolean;
  aboutOpen: boolean;
  showOfflineBanner: boolean;
}

interface PrototypeContextValue {
  // Visual system
  aesthetic: AestheticId;
  setAesthetic: (id: AestheticId) => void;
  theme: ThemeMode;
  toggleTheme: () => void;
  setTheme: (mode: ThemeMode) => void;
  artworkSet: ArtworkSetId;
  applyArtworkSet: (setId: ArtworkSetId) => void;
  artworkOverrides: Partial<Record<ArtworkSlotId, ArtworkSetId | string>>;
  setSlotArtwork: (slot: ArtworkSlotId, setOrUrl: ArtworkSetId | string) => void;
  resetArtworkOverrides: () => void;
  resolveArtwork: (slot: ArtworkSlotId) => string;
  studioHidden: boolean;
  setStudioHidden: (hidden: boolean) => void;
  studioOpen: boolean;
  setStudioOpen: (open: boolean) => void;

  // Navigation
  route: AppRoute;
  navigate: (route: AppRoute) => void;
  sidebarCollapsed: boolean;
  setSidebarCollapsed: (v: boolean) => void;
  exploreTab: ExploreTab;
  setExploreTab: (t: ExploreTab) => void;
  resourceTab: ResourceTab;
  setResourceTab: (t: ResourceTab) => void;

  // Library & Folders
  folders: FolderItem[];
  activeFolderId: string;
  setActiveFolderId: (id: string) => void;
  createFolder: (name: string) => void;
  renameFolder: (id: string, name: string) => void;
  deleteFolder: (id: string) => void;
  documents: DocumentItem[];
  moveDocuments: (docIds: string[], targetFolderId: string) => void;
  renameDocument: (docId: string, title: string) => void;
  setDocumentPurpose: (docId: string, purpose: DocumentPurpose) => void;
  deleteDocumentLocal: (docId: string) => void;
  saveHandwrittenCard: (docId: string, card: HandwrittenCard) => void;

  // Reader
  activeDocId: string;
  openDocument: (docId: string, paragraphId?: string, viewMode?: ReaderViewMode) => void;
  activeDoc: DocumentItem;
  readingMode: ReadingMode;
  setReadingMode: (m: ReadingMode) => void;
  readerViewMode: ReaderViewMode;
  setReaderViewMode: (m: ReaderViewMode) => void;
  textFoldLevel: TextFoldLevel;
  setTextFoldLevel: (l: TextFoldLevel) => void;
  translationMode: TranslationMode;
  setTranslationMode: (m: TranslationMode) => void;
  targetLang: 'zh-CN' | 'en' | 'ja';
  setTargetLang: (lang: 'zh-CN' | 'en' | 'ja') => void;
  structureRailOpen: boolean;
  setStructureRailOpen: (v: boolean) => void;
  inspectorOpen: boolean;
  setInspectorOpen: (v: boolean) => void;
  inspectorTab: InspectorTab;
  setInspectorTab: (t: InspectorTab) => void;
  readerFontSize: number;
  setReaderFontSize: (s: number) => void;
  readerSerifBody: boolean;
  setReaderSerifBody: (v: boolean) => void;
  wormholeTargetId: string | null;
  clearWormholeTarget: () => void;

  // RAG Clues & QA
  ragClues: RagClueItem[];
  setClueFeedback: (clueId: string, fb: 'helpful' | 'inaccurate') => void;
  qaScope: QaScope;
  setQaScope: (s: QaScope) => void;
  qaDepth: QaDepth;
  setQaDepth: (d: QaDepth) => void;
  qaMessages: QaMessage[];
  qaStreaming: boolean;
  askQuestion: (prompt: string) => void;
  clearQaMessages: () => void;

  // Annotations & Terminology
  annotations: LocalAnnotation[];
  addAnnotation: (entry: Omit<LocalAnnotation, 'id' | 'createdAt'>) => void;
  removeAnnotation: (id: string) => void;
  terms: ConfirmedTermEntry[];
  addTerm: (left: string, right: string, domain: string) => void;
  toggleTermStatus: (id: string) => void;
  deleteTerm: (id: string) => void;

  // Temp reading & Read-Later inbox
  readLaterFiles: ReadLaterFile[];
  activeTempFileId: string | null;
  openTempFile: (fileId: string) => void;
  removeReadLaterFile: (fileId: string) => void;
  promoteReadLaterToLibrary: (fileId: string) => void;
  checklist: ActionChecklistItem[];
  toggleChecklistItem: (id: string) => void;
  addChecklistItem: (text: string, origin: string) => void;

  // Audio Player & MindSync
  tracks: PodcastTrack[];
  activeTrackId: string;
  isPlaying: boolean;
  currentTimeSec: number;
  playbackRate: number;
  selectedVoicePair: string;
  setSelectedVoicePair: (v: string) => void;
  setPlaybackRate: (r: number) => void;
  playTrack: (trackId: string, autoPlay?: boolean) => void;
  togglePlayPause: () => void;
  seekTrack: (sec: number) => void;
  toggleTrackCache: (trackId: string) => void;
  archives: MindSyncArchiveItem[];
  markArchiveRead: (id: string) => void;
  triggerNewArchive: () => void;

  // Vector Resource Center (MiniLM only)
  vectorDocs: LocalVectorDocEntry[];
  minilmReady: boolean;
  minilmBackfilling: boolean;
  triggerMinilmBackfill: () => void;
  evictVectorDoc: (docId: string) => void;
  restoreVectorDoc: (docId: string) => void;

  // Settings & BYOK
  byok: ByokConfig;
  updateByok: (patch: Partial<ByokConfig>) => void;
  testByokConnection: () => void;
  defaultReadingMode: ReadingMode;
  setDefaultReadingMode: (m: ReadingMode) => void;

  // Overlays & Toasts
  overlays: ActiveOverlayState;
  setOverlay: <K extends keyof ActiveOverlayState>(key: K, value: ActiveOverlayState[K]) => void;
  toast: string | null;
  notify: (msg: string) => void;
}

const PrototypeContext = createContext<PrototypeContextValue | null>(null);

export function PrototypeProvider({ children }: { children: ReactNode }) {
  const [aesthetic, setAestheticState] = useState<AestheticId>('editorial');
  const [theme, setThemeState] = useState<ThemeMode>('light');
  const [artworkSet, setArtworkSet] = useState<ArtworkSetId>('editorial');
  const [artworkOverrides, setArtworkOverrides] = useState<Partial<Record<ArtworkSlotId, ArtworkSetId | string>>>({});
  const [studioHidden, setStudioHidden] = useState(false);
  const [studioOpen, setStudioOpen] = useState(false);

  const [route, setRoute] = useState<AppRoute>('home');
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [exploreTab, setExploreTab] = useState<ExploreTab>('tree');
  const [resourceTab, setResourceTab] = useState<ResourceTab>('overview');

  const [folders, setFolders] = useState<FolderItem[]>(INITIAL_FOLDERS);
  const [activeFolderId, setActiveFolderId] = useState<string>('all');
  const [documents, setDocuments] = useState<DocumentItem[]>(INITIAL_DOCUMENTS);
  const [activeDocId, setActiveDocId] = useState<string>('doc-peft');

  const [readingMode, setReadingMode] = useState<ReadingMode>('immersive');
  const [readerViewMode, setReaderViewMode] = useState<ReaderViewMode>('reading');
  const [textFoldLevel, setTextFoldLevel] = useState<TextFoldLevel>('L3');
  const [translationMode, setTranslationMode] = useState<TranslationMode>('source');
  const [targetLang, setTargetLang] = useState<'zh-CN' | 'en' | 'ja'>('zh-CN');
  const [structureRailOpen, setStructureRailOpen] = useState(true);
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [inspectorTab, setInspectorTab] = useState<InspectorTab>('clues');
  const [readerFontSize, setReaderFontSize] = useState(16);
  const [readerSerifBody, setReaderSerifBody] = useState(false);
  const [wormholeTargetId, setWormholeTargetId] = useState<string | null>(null);

  const [ragClues, setRagClues] = useState<RagClueItem[]>(INITIAL_RAG_CLUES);
  const [qaScope, setQaScope] = useState<QaScope>('document');
  const [qaDepth, setQaDepth] = useState<QaDepth>('guided');
  const [qaMessages, setQaMessages] = useState<QaMessage[]>([
    {
      id: 'qa-seed-1',
      role: 'user',
      content: '为什么 LoRA 初始化时 B 矩阵必须全零，而 A 矩阵用高斯随机？',
      scope: 'document',
      depth: 'guided',
      createdAt: '14:12',
    },
    {
      id: 'qa-seed-2',
      role: 'assistant',
      content: '核心原因是确保微调启动瞬间 $\\Delta W = \\frac{\\alpha}{r}BA = 0$，模型输出与原始预训练权重 $W_0$ 严格一致，避免随机噪声在第一步破坏已学到的语言表征。同时 $A$ 保留随机非零值，可以打破对称性，让梯度顺利回传至两个旁路矩阵。',
      scope: 'document',
      depth: 'guided',
      providerLabel: '云端问答 · 可切换本地 BYOK',
      citations: [
        {
          docId: 'doc-peft',
          docTitle: 'PEFT 讲义｜从注意力到低秩适配',
          paragraphId: 'peft-p4',
          snippet: '训练开始时对 A 采用随机高斯初始化，对 B 采用全零初始化，保证初始状态 ΔW = 0。',
          pageIndex: 4,
        },
      ],
      createdAt: '14:12',
    },
  ]);
  const [qaStreaming, setQaStreaming] = useState(false);

  const [annotations, setAnnotations] = useState<LocalAnnotation[]>(INITIAL_ANNOTATIONS);
  const [terms, setTerms] = useState<ConfirmedTermEntry[]>(INITIAL_TERMS);

  const [readLaterFiles, setReadLaterFiles] = useState<ReadLaterFile[]>(INITIAL_READ_LATER);
  const [activeTempFileId, setActiveTempFileId] = useState<string | null>(INITIAL_READ_LATER[0]?.id ?? null);
  const [checklist, setChecklist] = useState<ActionChecklistItem[]>(INITIAL_CHECKLIST);

  const [tracks, setTracks] = useState<PodcastTrack[]>(INITIAL_PODCAST_TRACKS);
  const [activeTrackId, setActiveTrackId] = useState<string>('track-peft');
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTimeSec, setCurrentTimeSec] = useState(34);
  const [playbackRate, setPlaybackRate] = useState(1.0);
  const [selectedVoicePair, setSelectedVoicePair] = useState('林舟 & 沈知（沉稳对谈）');
  const [archives, setArchives] = useState<MindSyncArchiveItem[]>(INITIAL_MINDSYNC_ARCHIVES);

  const [vectorDocs, setVectorDocs] = useState<LocalVectorDocEntry[]>(INITIAL_VECTOR_DOCS);
  const [minilmReady] = useState(true);
  const [minilmBackfilling, setMinilmBackfilling] = useState(false);

  const [byok, setByok] = useState<ByokConfig>({
    enabled: false,
    protocol: 'openai',
    baseUrl: 'https://api.openai.com/v1',
    model: 'gpt-4.1-mini',
    apiKeyMask: '',
    lastTestStatus: 'idle',
  });
  const [defaultReadingMode, setDefaultReadingMode] = useState<ReadingMode>('immersive');

  const [overlays, setOverlays] = useState<ActiveOverlayState>({
    searchOpen: false,
    terminologyOpen: false,
    captureOpen: false,
    captureTab: 'paste',
    externalShareOpen: false,
    quickLookupText: null,
    duplicateDialogOpen: false,
    aboutOpen: false,
    showOfflineBanner: false,
  });

  const [toast, setToast] = useState<string | null>(null);

  const notify = useCallback((msg: string) => {
    setToast(msg);
  }, []);

  useEffect(() => {
    if (!toast) return;
    const t = window.setTimeout(() => setToast(null), 2600);
    return () => window.clearTimeout(t);
  }, [toast]);

  // Sync aesthetic + theme attributes to <html>
  useEffect(() => {
    document.documentElement.setAttribute('data-aesthetic', aesthetic);
    document.documentElement.setAttribute('data-theme', theme);
  }, [aesthetic, theme]);

  // Global keyboard shortcuts: Cmd/Ctrl+K search, Shift+V hide/show visual studio, Esc close overlays
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setOverlays((prev) => ({ ...prev, searchOpen: !prev.searchOpen }));
      } else if (e.shiftKey && e.key.toLowerCase() === 'v' && !(e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement)) {
        e.preventDefault();
        setStudioHidden((prev) => !prev);
      } else if (e.key === 'Escape') {
        setOverlays((prev) => ({
          ...prev,
          searchOpen: false,
          terminologyOpen: false,
          captureOpen: false,
          externalShareOpen: false,
          quickLookupText: null,
          duplicateDialogOpen: false,
          aboutOpen: false,
        }));
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  // Simulated audio playback ticker
  useEffect(() => {
    if (!isPlaying) return;
    const track = tracks.find((t) => t.id === activeTrackId);
    const maxSec = track?.durationSec ?? 180;
    const id = window.setInterval(() => {
      setCurrentTimeSec((prev) => {
        if (prev + playbackRate >= maxSec) {
          setIsPlaying(false);
          return maxSec;
        }
        return prev + playbackRate;
      });
    }, 1000);
    return () => window.clearInterval(id);
  }, [isPlaying, activeTrackId, tracks, playbackRate]);

  const setAesthetic = useCallback((id: AestheticId) => {
    setAestheticState(id);
    setArtworkSet(id);
    setArtworkOverrides({});
  }, []);

  const toggleTheme = useCallback(() => {
    setThemeState((prev) => (prev === 'light' ? 'dark' : 'light'));
  }, []);

  const applyArtworkSet = useCallback((setId: ArtworkSetId) => {
    setArtworkSet(setId);
    setArtworkOverrides({});
  }, []);

  const setSlotArtwork = useCallback((slot: ArtworkSlotId, setOrUrl: ArtworkSetId | string) => {
    setArtworkOverrides((prev) => ({ ...prev, [slot]: setOrUrl }));
  }, []);

  const resetArtworkOverrides = useCallback(() => {
    setArtworkOverrides({});
  }, []);

  const resolveArtwork = useCallback(
    (slot: ArtworkSlotId) => {
      const override = artworkOverrides[slot];
      if (!override) return ARTWORK_PATHS[artworkSet][slot];
      if (override === 'editorial' || override === 'swiss' || override === 'maritime') {
        return ARTWORK_PATHS[override][slot];
      }
      return override;
    },
    [artworkOverrides, artworkSet],
  );

  const navigate = useCallback((next: AppRoute) => {
    setRoute(next);
    window.scrollTo({ top: 0, behavior: 'auto' });
  }, []);

  const activeDoc = useMemo(
    () => documents.find((d) => d.id === activeDocId) ?? documents[0],
    [documents, activeDocId],
  );

  const openDocument = useCallback(
    (docId: string, paragraphId?: string, viewMode?: ReaderViewMode) => {
      const doc = documents.find((d) => d.id === docId);
      if (!doc) return;
      setActiveDocId(docId);
      if (viewMode) {
        setReaderViewMode(viewMode);
      } else if (doc.kind === 'handwritten') {
        setReaderViewMode('handwritten');
      } else {
        setReaderViewMode('reading');
      }
      setRoute('reader');
      if (paragraphId) {
        setWormholeTargetId(paragraphId);
        window.setTimeout(() => {
          document.getElementById(`para-${paragraphId}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }, 120);
      } else {
        window.scrollTo({ top: 0, behavior: 'auto' });
      }
    },
    [documents],
  );

  const clearWormholeTarget = useCallback(() => setWormholeTargetId(null), []);

  const createFolder = useCallback(
    (name: string) => {
      const trimmed = name.trim();
      if (!trimmed) return;
      const newId = `folder-${Date.now()}`;
      setFolders((prev) => [...prev, { id: newId, name: trimmed, description: '自定义资料夹' }]);
      notify(`已创建文件夹「${trimmed}」`);
    },
    [notify],
  );

  const renameFolder = useCallback(
    (id: string, name: string) => {
      const trimmed = name.trim();
      if (!trimmed) return;
      setFolders((prev) => prev.map((f) => (f.id === id ? { ...f, name: trimmed } : f)));
      notify(`已重命名为「${trimmed}」`);
    },
    [notify],
  );

  const deleteFolder = useCallback(
    (id: string) => {
      if (id === 'inbox') return;
      setDocuments((prev) => prev.map((d) => (d.folderId === id ? { ...d, folderId: 'inbox' } : d)));
      setFolders((prev) => prev.filter((f) => f.id !== id));
      setActiveFolderId((prev) => (prev === id ? 'all' : prev));
      notify('已删除文件夹，内含资料已移回「待整理」');
    },
    [notify],
  );

  const moveDocuments = useCallback(
    (docIds: string[], targetFolderId: string) => {
      const set = new Set(docIds);
      setDocuments((prev) => prev.map((d) => (set.has(d.id) ? { ...d, folderId: targetFolderId } : d)));
      const targetName = folders.find((f) => f.id === targetFolderId)?.name ?? '待整理';
      notify(`已将 ${docIds.length} 份资料移入「${targetName}」`);
    },
    [folders, notify],
  );

  const renameDocument = useCallback(
    (docId: string, title: string) => {
      const trimmed = title.trim();
      if (!trimmed) return;
      setDocuments((prev) => prev.map((d) => (d.id === docId ? { ...d, title: trimmed } : d)));
      notify('已更新资料标题');
    },
    [notify],
  );

  const setDocumentPurpose = useCallback(
    (docId: string, purpose: DocumentPurpose) => {
      setDocuments((prev) => prev.map((d) => (d.id === docId ? { ...d, purpose } : d)));
      notify(purpose === 'study' ? '已设为「学习主材料」' : '已设为「参考记录」');
    },
    [notify],
  );

  const deleteDocumentLocal = useCallback(
    (docId: string) => {
      if (documents.length <= 1) {
        notify('原型至少保留 1 份示例资料');
        return;
      }
      setDocuments((prev) => prev.filter((d) => d.id !== docId));
      notify('已从本机书架移除');
    },
    [documents.length, notify],
  );

  const saveHandwrittenCard = useCallback(
    (docId: string, card: HandwrittenCard) => {
      setDocuments((prev) =>
        prev.map((d) =>
          d.id === docId
            ? {
                ...d,
                handwrittenCard: card,
                indexability: card.status === 'confirmed' ? 'green' : d.indexability,
                ragStatus: card.status === 'confirmed' ? 'ready' : d.ragStatus,
              }
            : d,
        ),
      );
      notify(card.status === 'confirmed' ? '手写索引卡已确认，并纳入本机检索' : '手写索引卡草稿已保存');
    },
    [notify],
  );

  const setClueFeedback = useCallback(
    (clueId: string, fb: 'helpful' | 'inaccurate') => {
      setRagClues((prev) => prev.map((c) => (c.id === clueId ? { ...c, feedback: fb } : c)));
      notify(fb === 'helpful' ? '已记录「有帮助」，将用于后续重排校准' : '已记录「不准确」，已降低相似提示权重');
    },
    [notify],
  );

  const askQuestion = useCallback(
    (prompt: string) => {
      const trimmed = prompt.trim();
      if (!trimmed) return;
      const now = new Date();
      const timeStr = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
      const userMsg: QaMessage = {
        id: `qa-u-${Date.now()}`,
        role: 'user',
        content: trimmed,
        scope: qaScope,
        depth: qaDepth,
        createdAt: timeStr,
      };
      setQaMessages((prev) => [...prev, userMsg]);
      setQaStreaming(true);
      const scopeLabelMap: Record<QaScope, string> = {
        document: '仅当前文档',
        folder: '当前文件夹',
        library: '全部个人库',
        general: '通用补充',
      };
      const depthLabelMap: Record<QaDepth, string> = {
        quick: '速答',
        guided: '精讲',
        deep: '深度溯源',
      };
      window.setTimeout(() => {
        const reply: QaMessage = {
          id: `qa-a-${Date.now() + 1}`,
          role: 'assistant',
          content:
            qaDepth === 'quick'
              ? `基于「${scopeLabelMap[qaScope]}」的速答：${activeDoc.title} 指出低秩分解 $\\Delta W = \\frac{\\alpha}{r}BA$ 能在冻结主干参数前提下将可训练参数降至约 0.3%。`
              : `基于「${scopeLabelMap[qaScope]} · ${depthLabelMap[qaDepth]}」模式核对原文后：\n\n1. 关键公式约束为 $W = W_0 + \\frac{\\alpha}{r}BA$，其中 $r \\ll \\min(d, k)$。\n2. 与您书架中的《Attention Is All You Need》相比，两者都利用低维子空间投影来平衡表达能力与计算开销。\n3. 建议优先从 $r=8, \\alpha=16$ 起步，同时跟踪负例误报率。`,
          scope: qaScope,
          depth: qaDepth,
          providerLabel: byok.enabled ? `BYOK · ${byok.model}` : '云端问答服务',
          citations: [
            {
              docId: activeDoc.id,
              docTitle: activeDoc.title,
              paragraphId: activeDoc.paragraphs[Math.min(1, activeDoc.paragraphs.length - 1)]?.id ?? 'peft-p1',
              snippet: activeDoc.paragraphs[Math.min(1, activeDoc.paragraphs.length - 1)]?.text.slice(0, 54) ?? '核心定义摘录',
              pageIndex: 2,
            },
          ],
          createdAt: timeStr,
        };
        setQaMessages((prev) => [...prev, reply]);
        setQaStreaming(false);
      }, 650);
    },
    [qaScope, qaDepth, activeDoc, byok.enabled, byok.model],
  );

  const clearQaMessages = useCallback(() => {
    setQaMessages([]);
    notify('已清空当前对话记录');
  }, [notify]);

  const addAnnotation = useCallback(
    (entry: Omit<LocalAnnotation, 'id' | 'createdAt'>) => {
      const created: LocalAnnotation = {
        ...entry,
        id: `ann-${Date.now()}`,
        createdAt: '刚刚',
      };
      setAnnotations((prev) => [created, ...prev]);
      notify(entry.sourceUnarchived ? '已保存独立摘录（原件未保存）' : '已保存至本机笔记');
    },
    [notify],
  );

  const removeAnnotation = useCallback(
    (id: string) => {
      setAnnotations((prev) => prev.filter((a) => a.id !== id));
      notify('已删除笔记');
    },
    [notify],
  );

  const addTerm = useCallback(
    (left: string, right: string, domain: string) => {
      const l = left.trim();
      const r = right.trim();
      if (!l || !r) return;
      const entry: ConfirmedTermEntry = {
        id: `term-${Date.now()}`,
        left: l,
        right: r,
        domain: domain.trim() || '通用',
        sourceDocTitle: '用户手动确认',
        status: 'active',
        createdAt: '2026-12-27',
      };
      setTerms((prev) => [entry, ...prev]);
      notify(`已添加词条「${l} = ${r}」，检索立即生效`);
    },
    [notify],
  );

  const toggleTermStatus = useCallback(
    (id: string) => {
      setTerms((prev) =>
        prev.map((t) =>
          t.id === id ? { ...t, status: t.status === 'active' ? 'revoked' : 'active' } : t,
        ),
      );
      notify('词条状态已更新，搜索结果已同步刷新');
    },
    [notify],
  );

  const deleteTerm = useCallback(
    (id: string) => {
      setTerms((prev) => prev.filter((t) => t.id !== id));
      notify('已移除词条');
    },
    [notify],
  );

  const openTempFile = useCallback((fileId: string) => {
    setActiveTempFileId(fileId);
    setRoute('temp');
  }, []);

  const removeReadLaterFile = useCallback(
    (fileId: string) => {
      setReadLaterFiles((prev) => {
        const next = prev.filter((f) => f.id !== fileId);
        if (activeTempFileId === fileId) {
          setActiveTempFileId(next[0]?.id ?? null);
        }
        return next;
      });
      notify('已从本机收件箱移除临时副本');
    },
    [activeTempFileId, notify],
  );

  const promoteReadLaterToLibrary = useCallback(
    (fileId: string) => {
      const file = readLaterFiles.find((f) => f.id === fileId);
      if (!file) return;
      const newDoc: DocumentItem = {
        id: `doc-promoted-${Date.now()}`,
        title: file.fileName.replace(/\.[^.]+$/, ''),
        subtitle: `由本机收件箱转入 · 来自${file.receivedFrom}`,
        kind: file.mimeType === 'application/pdf' ? 'pdf' : 'handwritten',
        purpose: 'study',
        folderId: 'inbox',
        sourceLabel: `${file.receivedFrom}转入`,
        createdAt: '2026-12-27',
        updatedAt: '2026-12-27',
        readProgress: 0,
        parseStatus: 'ready',
        ragStatus: 'pending',
        vectorChunks: 0,
        wordCount: 1200,
        readingMinutes: 6,
        indexability: 'green',
        paragraphs: file.samplePages.map((sp) => ({
          id: `prom-p-${sp.page}`,
          heading: sp.heading,
          level: 2 as const,
          text: sp.body,
          pageIndex: sp.page,
          isKeySentence: true,
        })),
        studyMapSummary: {
          overview: file.summaryHint,
          keyConcepts: ['待补充语义索引'],
          hardPoints: [],
        },
      };
      setDocuments((prev) => [newDoc, ...prev]);
      setReadLaterFiles((prev) => prev.filter((f) => f.id !== fileId));
      setActiveTempFileId(null);
      notify(`「${newDoc.title}」已转入书架待整理`);
    },
    [readLaterFiles, notify],
  );

  const toggleChecklistItem = useCallback((id: string) => {
    setChecklist((prev) => prev.map((c) => (c.id === id ? { ...c, done: !c.done } : c)));
  }, []);

  const addChecklistItem = useCallback(
    (text: string, origin: string) => {
      const trimmed = text.trim();
      if (!trimmed) return;
      setChecklist((prev) => [{ id: `chk-${Date.now()}`, text: trimmed, done: false, origin }, ...prev]);
      notify('已添加到临时行动清单');
    },
    [notify],
  );

  const playTrack = useCallback((trackId: string, autoPlay = true) => {
    setActiveTrackId(trackId);
    setCurrentTimeSec(0);
    setIsPlaying(autoPlay);
  }, []);

  const togglePlayPause = useCallback(() => setIsPlaying((p) => !p), []);
  const seekTrack = useCallback((sec: number) => setCurrentTimeSec(sec), []);

  const toggleTrackCache = useCallback(
    (trackId: string) => {
      setTracks((prev) =>
        prev.map((t) => (t.id === trackId ? { ...t, cachedLocally: !t.cachedLocally } : t)),
      );
      notify('音频本地缓存状态已更新');
    },
    [notify],
  );

  const markArchiveRead = useCallback((id: string) => {
    setArchives((prev) => prev.map((a) => (a.id === id ? { ...a, unread: false } : a)));
  }, []);

  const triggerNewArchive = useCallback(() => {
    const newArc: MindSyncArchiveItem = {
      id: `arc-${Date.now()}`,
      month: '2026 年 12 月',
      title: '本期新增：注意力与低秩适配复盘',
      periodLabel: '刚刚生成（原型模拟）',
      docCount: documents.length,
      keywords: ['PEFT', '手写门控', '本机检索'],
      unread: true,
      summary: '已聚合本设备最近更新的文档摘要与笔记线索，点击即可试听复盘音频。',
      trackId: 'track-mindsync-dec',
    };
    setArchives((prev) => [newArc, ...prev]);
    notify('已生成新的思想织锦复盘归档');
  }, [documents.length, notify]);

  const triggerMinilmBackfill = useCallback(() => {
    setMinilmBackfilling(true);
    window.setTimeout(() => {
      setMinilmBackfilling(false);
      notify('本机 MiniLM 向量补算完成（全部文档已同步）');
    }, 1100);
  }, [notify]);

  const evictVectorDoc = useCallback(
    (docId: string) => {
      setVectorDocs((prev) => prev.map((v) => (v.docId === docId ? { ...v, status: 'evicted' } : v)));
      notify('已逐出本机向量副本，保留云端元数据以便随时恢复');
    },
    [notify],
  );

  const restoreVectorDoc = useCallback(
    (docId: string) => {
      setVectorDocs((prev) => prev.map((v) => (v.docId === docId ? { ...v, status: 'active', lastAccessed: '刚刚' } : v)));
      notify('已恢复本机 MiniLM 向量索引');
    },
    [notify],
  );

  const updateByok = useCallback((patch: Partial<ByokConfig>) => {
    setByok((prev) => ({ ...prev, ...patch }));
  }, []);

  const testByokConnection = useCallback(() => {
    setByok((prev) => ({ ...prev, lastTestStatus: 'testing' }));
    window.setTimeout(() => {
      setByok((prev) => ({ ...prev, lastTestStatus: 'ok', lastTestLatencyMs: 312 }));
      notify('BYOK 连通性模拟测试成功（312 ms）');
    }, 850);
  }, [notify]);

  const setOverlay = useCallback(
    <K extends keyof ActiveOverlayState>(key: K, value: ActiveOverlayState[K]) => {
      setOverlays((prev) => ({ ...prev, [key]: value }));
    },
    [],
  );

  const value: PrototypeContextValue = {
    aesthetic,
    setAesthetic,
    theme,
    toggleTheme,
    setTheme: setThemeState,
    artworkSet,
    applyArtworkSet,
    artworkOverrides,
    setSlotArtwork,
    resetArtworkOverrides,
    resolveArtwork,
    studioHidden,
    setStudioHidden,
    studioOpen,
    setStudioOpen,
    route,
    navigate,
    sidebarCollapsed,
    setSidebarCollapsed,
    exploreTab,
    setExploreTab,
    resourceTab,
    setResourceTab,
    folders,
    activeFolderId,
    setActiveFolderId,
    createFolder,
    renameFolder,
    deleteFolder,
    documents,
    moveDocuments,
    renameDocument,
    setDocumentPurpose,
    deleteDocumentLocal,
    saveHandwrittenCard,
    activeDocId,
    openDocument,
    activeDoc,
    readingMode,
    setReadingMode,
    readerViewMode,
    setReaderViewMode,
    textFoldLevel,
    setTextFoldLevel,
    translationMode,
    setTranslationMode,
    targetLang,
    setTargetLang,
    structureRailOpen,
    setStructureRailOpen,
    inspectorOpen,
    setInspectorOpen,
    inspectorTab,
    setInspectorTab,
    readerFontSize,
    setReaderFontSize,
    readerSerifBody,
    setReaderSerifBody,
    wormholeTargetId,
    clearWormholeTarget,
    ragClues,
    setClueFeedback,
    qaScope,
    setQaScope,
    qaDepth,
    setQaDepth,
    qaMessages,
    qaStreaming,
    askQuestion,
    clearQaMessages,
    annotations,
    addAnnotation,
    removeAnnotation,
    terms,
    addTerm,
    toggleTermStatus,
    deleteTerm,
    readLaterFiles,
    activeTempFileId,
    openTempFile,
    removeReadLaterFile,
    promoteReadLaterToLibrary,
    checklist,
    toggleChecklistItem,
    addChecklistItem,
    tracks,
    activeTrackId,
    isPlaying,
    currentTimeSec,
    playbackRate,
    selectedVoicePair,
    setSelectedVoicePair,
    setPlaybackRate,
    playTrack,
    togglePlayPause,
    seekTrack,
    toggleTrackCache,
    archives,
    markArchiveRead,
    triggerNewArchive,
    vectorDocs,
    minilmReady,
    minilmBackfilling,
    triggerMinilmBackfill,
    evictVectorDoc,
    restoreVectorDoc,
    byok,
    updateByok,
    testByokConnection,
    defaultReadingMode,
    setDefaultReadingMode,
    overlays,
    setOverlay,
    toast,
    notify,
  };

  return <PrototypeContext.Provider value={value}>{children}</PrototypeContext.Provider>;
}

export function usePrototypeStore() {
  const ctx = useContext(PrototypeContext);
  if (!ctx) throw new Error('usePrototypeStore must be used inside PrototypeProvider');
  return ctx;
}
