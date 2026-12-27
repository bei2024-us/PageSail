import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  CheckCircle2,
  Loader2,
  Plus,
  RotateCcw,
  Compass,
  Trash2,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { cn } from '../lib/utils';
import { MathRichText } from './MathRichText';
import type { DocumentItem } from '../types/document';
import { fetchDocumentSourceUrl } from '../api/documentSource';
import {
  createHandwrittenCard,
  deleteHandwrittenCard,
  draftHandwrittenCard,
  listHandwrittenCards,
  updateHandwrittenCard,
  type HandwrittenCardItem,
  type HandwrittenCardSourceOrigin,
} from '../api/handwrittenCards';
import { normalizeCardKeywords, validateHandwrittenCardInput } from '../lib/indexabilityGate';

type HandwrittenCardViewerProps = {
  document: DocumentItem;
  isDarkMode?: boolean;
  allowRemoteFetch?: boolean;
};

type CardFormState = {
  editingId: string | null;
  title: string;
  keywordsInput: string;
  summary: string;
  sourceOrigin: HandwrittenCardSourceOrigin;
  confirmed: boolean;
  allowRagIndex: boolean;
};

const EMPTY_FORM: CardFormState = {
  editingId: null,
  title: '',
  keywordsInput: '',
  summary: '',
  sourceOrigin: 'user_note',
  confirmed: false,
  allowRagIndex: false,
};

export const HandwrittenCardViewer: React.FC<HandwrittenCardViewerProps> = ({
  document,
  isDarkMode = false,
  allowRemoteFetch = true,
}) => {
  const [imageUrl, setImageUrl] = useState<string | null>(
    document.image_assets?.[0]?.image_url ?? null,
  );
  const [imageLoading, setImageLoading] = useState(false);
  const [imageError, setImageError] = useState<string | null>(null);
  const [imageRefreshToken, setImageRefreshToken] = useState(0);
  const imageRetryCountRef = useRef(0);
  const [zoom, setZoom] = useState(1);

  useEffect(() => {
    imageRetryCountRef.current = 0;
    draftSessionRef.current += 1;
  }, [document.id]);

  const [cards, setCards] = useState<HandwrittenCardItem[]>([]);
  const [cardsLoading, setCardsLoading] = useState(false);
  const [cardsError, setCardsError] = useState<string | null>(null);

  const [formOpen, setFormOpen] = useState(false);
  const [form, setForm] = useState<CardFormState>(EMPTY_FORM);
  const [saving, setSaving] = useState(false);
  const [drafting, setDrafting] = useState(false);
  const [hint, setHint] = useState('');
  const [formError, setFormError] = useState<string | null>(null);
  const draftSessionRef = useRef(0);
  const draftRequestSeqRef = useRef(0);

  useEffect(() => {
    let active = true;
    const fallbackUrl = document.image_assets?.[0]?.image_url ?? null;
    setImageUrl(fallbackUrl);
    setImageError(null);
    if (!document.has_source_original || (!allowRemoteFetch && imageRefreshToken === 0)) {
      setImageLoading(false);
      return () => {
        active = false;
      };
    }

    setImageLoading(true);
    fetchDocumentSourceUrl(document.id)
      .then((res) => {
        if (active && res.signed_url) {
          setImageUrl(res.signed_url);
        }
      })
      .catch((err) => {
        if (active && !fallbackUrl) {
          setImageError(err instanceof Error ? err.message : '原图加载失败');
        }
      })
      .finally(() => {
        if (active) setImageLoading(false);
      });
    return () => {
      active = false;
    };
  }, [document.id, document.has_source_original, document.image_assets, imageRefreshToken, allowRemoteFetch]);

  const handleImageError = useCallback(() => {
    if (document.has_source_original && imageRetryCountRef.current < 1) {
      imageRetryCountRef.current += 1;
      setImageError(null);
      setImageRefreshToken((n) => n + 1);
      return;
    }
    setImageUrl(null);
    setImageError('原图加载失败，签名可能已过期或网络异常。');
  }, [document.has_source_original]);

  const handleRetryImage = useCallback(() => {
    imageRetryCountRef.current = 0;
    setImageError(null);
    setImageRefreshToken((n) => n + 1);
  }, []);

  const loadCards = useCallback(async () => {
    if (!allowRemoteFetch) return;
    setCardsLoading(true);
    setCardsError(null);
    try {
      const items = await listHandwrittenCards(document.id);
      setCards(Array.isArray(items) ? items : []);
    } catch (err) {
      setCardsError(err instanceof Error ? err.message : '索引卡加载失败');
    } finally {
      setCardsLoading(false);
    }
  }, [document.id, allowRemoteFetch]);

  useEffect(() => {
    loadCards();
  }, [loadCards]);

  const openCreateForm = () => {
    draftSessionRef.current += 1;
    setForm({
      ...EMPTY_FORM,
      title: document.title || '',
    });
    setFormError(null);
    setFormOpen(true);
  };

  const openEditForm = (card: HandwrittenCardItem) => {
    draftSessionRef.current += 1;
    setForm({
      editingId: card.id,
      title: card.title,
      keywordsInput: card.keywords.join(', '),
      summary: card.summary,
      sourceOrigin: card.source_origin,
      confirmed: card.confirmed,
      allowRagIndex: card.allow_rag_index,
    });
    setFormError(null);
    setFormOpen(true);
  };

  const handleGenerateDraft = async (useAi: boolean) => {
    const docIdAtStart = document.id;
    const sessionAtStart = draftSessionRef.current;
    const seq = ++draftRequestSeqRef.current;
    setDrafting(true);
    setFormError(null);
    try {
      const draft = await draftHandwrittenCard(docIdAtStart, { hint, useAi });
      if (document.id !== docIdAtStart || draftSessionRef.current !== sessionAtStart || draftRequestSeqRef.current !== seq) return;
      setForm((prev) => ({
        ...prev,
        title: draft.title || prev.title || document.title || '',
        keywordsInput: draft.keywords.join(', '),
        summary: draft.summary || prev.summary,
        sourceOrigin: draft.source_origin,
        confirmed: false,
        allowRagIndex: false,
      }));
      setFormOpen(true);
    } catch (err) {
      if (document.id === docIdAtStart && draftSessionRef.current === sessionAtStart && draftRequestSeqRef.current === seq) {
        setFormError(err instanceof Error ? err.message : '提取草稿失败，请稍后重试');
      }
    } finally {
      if (draftRequestSeqRef.current === seq) setDrafting(false);
    }
  };

  const handleSave = async (event: React.FormEvent) => {
    event.preventDefault();
    const validationError = validateHandwrittenCardInput({
      title: form.title,
      confirmed: form.confirmed,
      allowRagIndex: form.allowRagIndex,
    });
    if (validationError) {
      setFormError(validationError);
      return;
    }

    setSaving(true);
    setFormError(null);
    const payload = {
      title: form.title.trim(),
      keywords: normalizeCardKeywords(form.keywordsInput),
      summary: form.summary.trim(),
      source_origin: form.sourceOrigin,
      confirmed: form.confirmed,
      allow_rag_index: form.confirmed && form.allowRagIndex,
    };

    try {
      if (form.editingId) {
        await updateHandwrittenCard(form.editingId, payload);
      } else {
        await createHandwrittenCard(document.id, payload);
      }
      draftSessionRef.current += 1;
      setFormOpen(false);
      setForm(EMPTY_FORM);
      await loadCards();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : '保存索引卡失败');
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (cardId: string) => {
    try {
      await deleteHandwrittenCard(cardId);
      setCards((prev) => prev.filter((item) => item.id !== cardId));
    } catch (err) {
      setCardsError(err instanceof Error ? err.message : '删除索引卡失败');
    }
  };

  const cardSurface = isDarkMode ? 'scheme-dark' : 'scheme-light';

  return (
    <div className="mb-8 space-y-6 font-sans" data-testid="handwritten-card-viewer">
      {/* Native HD Image Viewer */}
      <section className={cn('ps-card p-4 text-[var(--ps-ink)]', cardSurface)}>
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="font-display text-sm font-semibold">高清原图查看</h2>
            <p className="text-xs text-[var(--ps-ink-secondary)]">保持手写/板书原貌，默认不强行切碎 OCR 污染向量库。</p>
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              aria-label="缩小原图"
              onClick={() => setZoom((z) => Math.max(0.5, Number((z - 0.25).toFixed(2))))}
              className="ps-btn-secondary px-2 py-1 text-xs"
            >
              <ZoomOut className="h-3.5 w-3.5" />
            </button>
            <span className="min-w-[3.2rem] text-center text-xs tabular-nums">
              {Math.round(zoom * 100)}%
            </span>
            <button
              type="button"
              aria-label="放大原图"
              onClick={() => setZoom((z) => Math.min(3, Number((z + 0.25).toFixed(2))))}
              className="ps-btn-secondary px-2 py-1 text-xs"
            >
              <ZoomIn className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              aria-label="重置缩放"
              onClick={() => setZoom(1)}
              className="ps-btn-secondary px-2 py-1 text-xs"
            >
              <RotateCcw className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        <div
          className="ps-card-subtle border border-[var(--ps-border)] max-h-[65vh] overflow-auto p-3"
        >
          {imageLoading ? (
            <div className="flex items-center justify-center gap-2 py-12 text-xs text-[var(--ps-ink-secondary)]">
              <Loader2 className="h-4 w-4 animate-spin" />
              <span>正在加载高清原图…</span>
            </div>
          ) : imageUrl ? (
            <img
              src={imageUrl}
              alt={document.title || '手写笔记原图'}
              onError={handleImageError}
              style={{ width: `${zoom * 100}%`, maxWidth: 'none' }}
              className="mx-auto block rounded-lg object-contain"
            />
          ) : (
            <div className="flex flex-col items-center justify-center gap-3 py-10 text-center text-xs opacity-80">
              <p>{imageError || '暂无可展示的原图（若未保留原件或尚未上传至私有存储，请重新导入）。'}</p>
              {document.has_source_original ? (
                <button
                  type="button"
                  onClick={handleRetryImage}
                  className="ps-btn-secondary px-3 py-1.5"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  重新加载原图
                </button>
              ) : null}
            </div>
          )}
        </div>
      </section>

      {/* Lightweight Handwritten Index Cards */}
      <section className={cn('ps-card p-4 text-[var(--ps-ink)]', cardSurface)}>
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="font-display text-sm font-semibold">手写索引卡</h2>
            <p className="text-xs text-[var(--ps-ink-secondary)]">
              用简短标题、主题词和一句话说明给原图贴上「档案封面」，人工核对后方可加入检索。
            </p>
          </div>
          <button
            type="button"
            onClick={openCreateForm}
            className="ps-btn-primary px-3 py-1.5 text-xs"
          >
            <Plus className="h-3.5 w-3.5" />
            新建索引卡
          </button>
        </div>

        {/* Optional Draft Assistant */}
        <div
          className="ps-card-subtle border border-[var(--ps-border)] mb-4 flex flex-wrap items-center gap-2 p-2.5 text-xs"
        >
          <input
            type="text"
            value={hint}
            onChange={(event) => setHint(event.target.value)}
            placeholder="可选：输入这页笔记的主题提示，用于提取草稿"
            className="ps-select min-w-0 grow basis-56 px-2.5 py-1.5 text-base sm:text-sm"
          />
          <button
            type="button"
            disabled={drafting}
            onClick={() => handleGenerateDraft(false)}
            className="ps-btn-secondary px-2.5 py-1.5 text-xs disabled:opacity-50"
          >
            规则提取草稿
          </button>
          <button
            type="button"
            disabled={drafting}
            onClick={() => handleGenerateDraft(true)}
            className="ps-btn-secondary px-2.5 py-1.5 text-xs disabled:opacity-50"
          >
            <Compass className="h-3.5 w-3.5" />
            AI 提词草稿
          </button>
        </div>

        {formOpen ? (
          <form
            onSubmit={handleSave}
            className="ps-card-subtle border border-[var(--ps-border)] mb-4 space-y-3 p-3.5 text-xs"
          >
            <div className="font-semibold">
              {form.editingId ? '编辑手写索引卡' : '新建手写索引卡'}
              {form.sourceOrigin === 'ai_verified_note' ? (
                <span className="ps-tag ml-2 bg-[var(--ps-warn-soft)] text-[var(--ps-warm-ink)]">
                  AI 辅助草稿（需核对）
                </span>
              ) : null}
            </div>
            <div>
              <label className="mb-1 block opacity-80">标题</label>
              <input
                type="text"
                value={form.title}
                onChange={(e) => { draftSessionRef.current += 1; setForm((prev) => ({ ...prev, title: e.target.value })); }}
                placeholder="例如：第 3 章 梯度下降草稿"
                className="ps-select w-full px-2.5 py-1.5 text-base sm:text-sm"
              />
            </div>
            <div>
              <label className="mb-1 block opacity-80">关键词（用逗号或换行分隔，最多 12 个）</label>
              <input
                type="text"
                value={form.keywordsInput}
                onChange={(e) => { draftSessionRef.current += 1; setForm((prev) => ({ ...prev, keywordsInput: e.target.value })); }}
                placeholder="梯度下降, 学习率, 动量"
                className="ps-select w-full px-2.5 py-1.5 text-base sm:text-sm"
              />
            </div>
            <div>
              <label className="mb-1 block opacity-80">一句话说明</label>
              <textarea
                rows={2}
                value={form.summary}
                onChange={(e) => { draftSessionRef.current += 1; setForm((prev) => ({ ...prev, summary: e.target.value })); }}
                placeholder="这页手写笔记的核心结论或想回看的原因"
                className="ps-select w-full px-2.5 py-1.5 text-base sm:text-sm"
              />
            </div>
            <div className="space-y-2 pt-1">
              <label className="flex cursor-pointer items-center gap-2">
                <input
                  type="checkbox"
                  checked={form.confirmed}
                  onChange={(e) => {
                    const nextConfirmed = e.target.checked;
                    setForm((prev) => ({
                      ...prev,
                      confirmed: nextConfirmed,
                      allowRagIndex: nextConfirmed ? prev.allowRagIndex : false,
                    }));
                  }}
                />
                <span>我已人工核对，标题、关键词与说明准确</span>
              </label>
              <label
                className={cn(
                  'flex items-center gap-2',
                  form.confirmed ? 'cursor-pointer' : 'cursor-not-allowed text-[var(--ps-ink-secondary)]',
                )}
              >
                <input
                  type="checkbox"
                  disabled={!form.confirmed}
                  checked={form.allowRagIndex}
                  onChange={(e) => setForm((prev) => ({ ...prev, allowRagIndex: e.target.checked }))}
                />
                <span>允许这张索引卡加入个人库搜索（RAG）</span>
              </label>
            </div>
            {formError ? (
              <p className="font-medium text-[var(--ps-danger)]">{formError}</p>
            ) : null}
            <div className="flex items-center gap-2 pt-1">
              <button
                type="submit"
                disabled={saving}
                className="ps-btn-primary px-3 py-1.5 text-xs disabled:opacity-50"
              >
                {saving ? '保存中…' : '保存索引卡'}
              </button>
              <button
                type="button"
                disabled={saving}
                onClick={() => {
                  setFormOpen(false);
                  setForm(EMPTY_FORM);
                  setFormError(null);
                }}
                className="ps-btn-secondary px-3 py-1.5 text-xs"
              >
                取消
              </button>
            </div>
          </form>
        ) : null}

        {cardsLoading ? (
          <div className="flex items-center gap-2 py-4 text-xs text-[var(--ps-ink-secondary)]">
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
            <span>正在读取索引卡…</span>
          </div>
        ) : cardsError ? (
          <p className="py-2 text-xs text-[var(--ps-danger)]">{cardsError}</p>
        ) : cards.length === 0 ? (
          <p className="py-2 text-xs text-[var(--ps-ink-secondary)]">还没有手写索引卡。新建一张后，以后就能通过主题词快速搜回这张原图。</p>
        ) : (
          <ul className="space-y-2.5">
            {cards.map((card) => (
              <li
                key={card.id}
                className="ps-card-subtle border border-[var(--ps-border)] p-3 text-xs"
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-semibold"><MathRichText text={card.title} inline compact /></span>
                      <span
                        className={cn(
                          'ps-tag',
                          card.source_origin === 'ai_verified_note'
                            ? 'bg-[var(--ps-accent-soft)] text-[var(--ps-accent)]'
                            : 'bg-[var(--ps-success-soft)] text-[var(--ps-success)]',
                        )}
                      >
                        {card.source_origin === 'ai_verified_note' ? 'AI 辅助已核对' : '人工手写卡'}
                      </span>
                      {card.confirmed && card.allow_rag_index ? (
                        <span className="ps-tag bg-[var(--ps-accent-soft)] text-[var(--ps-accent)]">
                          <CheckCircle2 className="h-3 w-3" />
                          已入搜索
                        </span>
                      ) : (
                        <span className="ps-tag bg-[var(--ps-surface-tint)]">
                          仅作封面
                        </span>
                      )}
                    </div>
                    {card.keywords.length > 0 ? (
                      <div className="flex flex-wrap gap-1">
                        {card.keywords.map((kw) => (
                          <span
                            key={kw}
                            className="rounded-md bg-[var(--ps-surface-tint)] px-1.5 py-0.5 text-[11px] break-all"
                          >
                            #<MathRichText text={kw} inline compact />
                          </span>
                        ))}
                      </div>
                    ) : null}
                    {card.summary ? <div className="opacity-85"><MathRichText text={card.summary} compact /></div> : null}
                  </div>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => openEditForm(card)}
                      className="ps-btn-secondary px-2 py-1 text-[11px]"
                    >
                      编辑
                    </button>
                    <button
                      type="button"
                      aria-label="删除索引卡"
                      onClick={() => handleDelete(card.id)}
                      className="inline-flex items-center justify-center gap-1 rounded-lg px-2 py-1.5 text-[var(--ps-danger)] hover:bg-[var(--ps-danger-soft)]"
                    >
                      <Trash2 className="h-3 w-3" />
                    </button>
                  </div>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
};
