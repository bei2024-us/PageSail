import { ArrowUpRight, BookMarked, Search, X } from 'lucide-react';
import { useMemo, useState } from 'react';
import { usePrototypeStore } from '../../store/usePrototypeStore';
import { cn } from '../../utils/cn';
import { MathText } from '../common/MathText';

type SearchTab = 'docs' | 'voice' | 'figures' | 'notes' | 'translations';
type MatchKind = 'literal' | 'confirmed_term' | 'semantic' | 'relation';

interface Hit {
  id: string;
  docId?: string;
  paragraphId?: string;
  title: string;
  snippet: string;
  provenance: string;
  matchKind: MatchKind;
}

const MATCH_BADGE: Record<MatchKind, { label: string; cls: string }> = {
  literal: { label: '原词命中', cls: 'bg-[var(--ps-bg-subtle)] text-[var(--ps-ink)]' },
  confirmed_term: { label: '已确认对应词', cls: 'bg-[var(--ps-success-soft)] text-[var(--ps-success)]' },
  semantic: { label: '语义相关', cls: 'bg-[var(--ps-accent-soft)] text-[var(--ps-accent)]' },
  relation: { label: '相关应用或分歧', cls: 'bg-[var(--ps-warm-soft)] text-[var(--ps-warm-ink)]' },
};

export function UnifiedSearchModal() {
  const {
    overlays,
    setOverlay,
    documents,
    folders,
    terms,
    annotations,
    openDocument,
    resolveArtwork,
  } = usePrototypeStore();

  const [query, setQuery] = useState('PEFT');
  const [literalOnly, setLiteralOnly] = useState(false);
  const [scopeFolderId, setScopeFolderId] = useState('all');
  const [tab, setTab] = useState<SearchTab>('docs');

  const activeTerms = useMemo(() => terms.filter((t) => t.status === 'active'), [terms]);

  const expandedKeywords = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q || literalOnly) return [];
    const out: string[] = [];
    for (const t of activeTerms) {
      if (t.left.toLowerCase().includes(q) || q.includes(t.left.toLowerCase())) {
        out.push(t.right.toLowerCase());
      } else if (t.right.toLowerCase().includes(q) || q.includes(t.right.toLowerCase())) {
        out.push(t.left.toLowerCase());
      }
    }
    return out;
  }, [query, literalOnly, activeTerms]);

  const hits = useMemo<Hit[]>(() => {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    const result: Hit[] = [];

    if (tab === 'notes') {
      for (const a of annotations) {
        if (a.quote.toLowerCase().includes(q) || a.note.toLowerCase().includes(q)) {
          result.push({
            id: a.id,
            docId: a.docId,
            paragraphId: a.paragraphId,
            title: a.sourceUnarchived ? '独立摘录（原件未保存）' : a.docTitle ?? '本机笔记',
            snippet: a.quote,
            provenance: a.sourceProvenance ?? `本机笔记 · ${a.createdAt}`,
            matchKind: 'literal',
          });
        }
      }
      return result;
    }

    for (const doc of documents) {
      if (scopeFolderId !== 'all' && doc.folderId !== scopeFolderId) continue;
      if (tab === 'voice' && doc.kind !== 'voice') continue;

      for (const p of doc.paragraphs) {
        if (tab === 'figures' && !p.figureCaption) continue;
        if (tab === 'translations' && !p.translation) continue;

        const targetText =
          tab === 'figures'
            ? p.figureCaption ?? ''
            : tab === 'translations'
              ? p.translation ?? ''
              : p.text;
        const lower = targetText.toLowerCase();

        if (lower.includes(q)) {
          result.push({
            id: `${doc.id}-${p.id}-${tab}`,
            docId: doc.id,
            paragraphId: p.id,
            title: doc.title,
            snippet: tab === 'translations' ? p.translation ?? '' : tab === 'figures' ? p.figureCaption ?? '' : p.text,
            provenance: `${doc.sourceLabel}${p.pageIndex ? ` · 第 ${p.pageIndex} 页` : ''}`,
            matchKind: 'literal',
          });
          continue;
        }

        if (!literalOnly && expandedKeywords.some((kw) => lower.includes(kw))) {
          result.push({
            id: `${doc.id}-${p.id}-term`,
            docId: doc.id,
            paragraphId: p.id,
            title: doc.title,
            snippet: p.text,
            provenance: `已确认词条扩展 · ${doc.sourceLabel}`,
            matchKind: 'confirmed_term',
          });
        }
      }

      // Add a semantic demo hit for natural language queries when not literalOnly
      if (!literalOnly && tab === 'docs' && /低秩|微调|只训练|adapter|lora|peft/i.test(q) && doc.id === 'doc-arxiv') {
        result.push({
          id: `${doc.id}-semantic`,
          docId: doc.id,
          paragraphId: 'arxiv-p2',
          title: doc.title,
          snippet: doc.paragraphs[1]?.text ?? '',
          provenance: '本地 MiniLM 语义向量 + 云端余弦复核',
          matchKind: 'semantic',
        });
      }
    }

    // Deduplicate by id
    const seen = new Set<string>();
    return result.filter((h) => (seen.has(h.id) ? false : (seen.add(h.id), true)));
  }, [query, literalOnly, scopeFolderId, tab, documents, annotations, expandedKeywords]);

  if (!overlays.searchOpen) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/45 p-3 sm:p-6 pt-[6vh]"
      onClick={(e) => {
        if (e.target === e.currentTarget) setOverlay('searchOpen', false);
      }}
    >
      <div
        role="dialog"
        aria-label="全库语义检索"
        className="w-full max-w-[720px] max-h-[84dvh] flex flex-col rounded-[18px] bg-[var(--ps-surface-raised)] border border-[var(--ps-border-strong)] shadow-[var(--ps-shadow-lg)] overflow-hidden"
      >
        {/* Search Input Row */}
        <div className="flex items-center gap-2.5 px-4 h-14 border-b border-[var(--ps-border)]">
          <Search className="w-5 h-5 text-[var(--ps-accent)] shrink-0" />
          <input
            autoFocus
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜原文、公式、术语（如 PEFT）或一句自然语言描述…"
            className="flex-1 bg-transparent outline-none text-base sm:text-[15px] text-[var(--ps-ink)]"
          />
          <button
            type="button"
            onClick={() => setOverlay('terminologyOpen', true)}
            className="hidden sm:inline-flex items-center gap-1 h-8 px-2.5 rounded-lg border border-[var(--ps-border)] text-[12px] font-medium text-[var(--ps-ink-secondary)] hover:border-[var(--ps-accent)] hover:text-[var(--ps-accent)] whitespace-nowrap"
          >
            <BookMarked className="w-3.5 h-3.5" />
            术语词典（{activeTerms.length}）
          </button>
          <button
            type="button"
            onClick={() => setOverlay('searchOpen', false)}
            aria-label="关闭搜索"
            className="grid place-items-center w-8 h-8 rounded-lg text-[var(--ps-ink-muted)] hover:bg-[var(--ps-bg-subtle)]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Scope & Mode Controls */}
        <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 bg-[var(--ps-bg-subtle)] border-b border-[var(--ps-border)] text-[12px]">
          <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar">
            {(
              [
                ['docs', '资料正文'],
                ['voice', '语音转写'],
                ['figures', '图注'],
                ['notes', '摘录与笔记'],
                ['translations', '译文字面'],
              ] as [SearchTab, string][]
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                onClick={() => setTab(id)}
                className={cn(
                  'h-7 px-2.5 rounded-md font-medium whitespace-nowrap transition-colors',
                  tab === id
                    ? 'bg-[var(--ps-surface)] text-[var(--ps-accent)] shadow-[var(--ps-shadow-sm)]'
                    : 'text-[var(--ps-ink-secondary)] hover:text-[var(--ps-ink)]',
                )}
              >
                {label}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <select
              value={scopeFolderId}
              onChange={(e) => setScopeFolderId(e.target.value)}
              aria-label="检索范围"
              className="h-7 px-2 rounded-md border border-[var(--ps-border)] bg-[var(--ps-surface)] text-[12px]"
            >
              <option value="all">全部个人库</option>
              {folders.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.name}
                </option>
              ))}
            </select>
            <label className="inline-flex items-center gap-1 text-[var(--ps-ink-secondary)] cursor-pointer">
              <input
                type="checkbox"
                checked={literalOnly}
                onChange={(e) => setLiteralOnly(e.target.checked)}
                className="accent-[var(--ps-accent)]"
              />
              只看原词
            </label>
          </div>
        </div>

        {/* Term expansion banner */}
        {!literalOnly && expandedKeywords.length > 0 && (
          <div className="px-4 py-2 bg-[var(--ps-success-soft)] text-[var(--ps-success)] text-[12px] flex items-center justify-between gap-2">
            <span>
              已启用已确认词条扩展：<strong>{query}</strong> ↔ {expandedKeywords.join(' / ')}
            </span>
            <button
              type="button"
              onClick={() => setOverlay('terminologyOpen', true)}
              className="underline shrink-0"
            >
              管理/撤销
            </button>
          </div>
        )}

        {/* Hits List */}
        <div className="flex-1 overflow-y-auto p-4 space-y-2.5">
          {hits.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-8 text-center">
              <img
                src={resolveArtwork('emptyState')}
                alt=""
                className="w-40 h-28 object-cover rounded-lg mb-3 ps-artwork-adaptive opacity-90"
              />
              <p className="text-[14px] font-medium">未在当前范围内找到匹配</p>
              <p className="text-[12.5px] text-[var(--ps-ink-muted)] mt-1">
                可尝试切换「全部个人库」、关闭「只看原词」或添加对应术语。
              </p>
            </div>
          ) : (
            hits.map((hit) => {
              const badge = MATCH_BADGE[hit.matchKind];
              return (
                <button
                  key={hit.id}
                  type="button"
                  onClick={() => {
                    if (hit.docId) {
                      setOverlay('searchOpen', false);
                      openDocument(hit.docId, hit.paragraphId);
                    }
                  }}
                  className="w-full p-3.5 rounded-[12px] border border-[var(--ps-border)] bg-[var(--ps-surface)] hover:border-[var(--ps-accent)] text-left transition-colors space-y-1.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className={cn('text-[11px] font-medium px-2 py-0.5 rounded-full whitespace-nowrap', badge.cls)}>
                      {badge.label}
                    </span>
                    <span className="text-[11.5px] text-[var(--ps-ink-muted)] inline-flex items-center gap-1 truncate">
                      {hit.provenance}
                      {hit.docId && <ArrowUpRight className="w-3.5 h-3.5 text-[var(--ps-accent)] shrink-0" />}
                    </span>
                  </div>
                  <p className="text-[14px] font-semibold text-[var(--ps-ink)]">{hit.title}</p>
                  <p className="text-[13px] text-[var(--ps-ink-secondary)] line-clamp-2 leading-[1.55]">
                    <MathText text={hit.snippet.replace(/\$\$/g, '$').replace(/\n+/g, ' ')} inline />
                  </p>
                </button>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
