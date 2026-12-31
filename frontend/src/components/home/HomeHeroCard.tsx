import { ArrowRight, Compass, Plus } from 'lucide-react';
import type { DocumentItem } from '../../types/document';
import { extractPlainTextPreview, formatReadableDocumentTitle } from '../../lib/documentTitle';
import { formatReadSeconds, type ReadingProgressEntry } from '../../offline/readingProgress';
import { getArtworkPath, type AestheticId } from '../../lib/aestheticPreferences';
import { LazyMathText } from '../LazyMathText';

interface HomeHeroCardProps {
  aesthetic: AestheticId;
  leadDoc: DocumentItem | null;
  progress: ReadingProgressEntry | null;
  folderName: string | null;
  loading: boolean;
  totalDocs: number;
  onOpenLead: (docId: string) => void;
  onStartCapture: () => void;
  onOpenExplore: () => void;
}

export function HomeHeroCard({
  aesthetic,
  leadDoc,
  progress,
  folderName,
  loading,
  totalDocs,
  onOpenLead,
  onStartCapture,
  onOpenExplore,
}: HomeHeroCardProps) {
  const heroArtwork = getArtworkPath(aesthetic, 'heroBanner');
  const emptyArtwork = getArtworkPath(aesthetic, 'emptyState');

  if (!leadDoc && !loading) {
    return (
      <section className="ps-card overflow-hidden">
        <div className="grid grid-cols-1 md:grid-cols-12 items-center">
          <div className="md:col-span-7 p-6 sm:p-8 space-y-3">
            <h2 className="font-display text-[24px] sm:text-[28px] font-semibold tracking-[-0.015em] text-[var(--ps-ink)] text-balance">
              留下想再读的内容
            </h2>
            <p className="max-w-[46ch] text-[14px] text-[var(--ps-ink-secondary)] leading-[1.55]">
              导入 PDF、网页链接、文字笔记或语音速记。所有内容支持离线缓存、原文定位与端侧 MiniLM 混合检索。
            </p>
            <div className="pt-2 flex flex-wrap items-center gap-2.5">
              <button
                type="button"
                onClick={onStartCapture}
                className="ps-btn-primary h-10 px-5 text-[14px]"
              >
                <Plus className="w-4 h-4" />
                <span>采集第一份资料</span>
              </button>
              <button
                type="button"
                onClick={onOpenExplore}
                className="ps-btn-secondary h-10 px-4 text-[14px]"
              >
                <Compass className="w-4 h-4" />
                <span>浏览知识探索</span>
              </button>
            </div>
          </div>
          <div className="md:col-span-5 aspect-[16/10] md:aspect-auto md:h-full min-h-[180px] md:min-h-[200px] relative overflow-hidden">
            <img
              src={emptyArtwork}
              alt="页航书架空状态插画"
              className="ps-artwork-adaptive h-full w-full object-cover"
            />
          </div>
        </div>
      </section>
    );
  }

  if (!leadDoc) {
    return (
      <section className="rounded-[var(--ps-radius-card)] border border-[var(--ps-border)] min-h-[212px] sm:min-h-[236px] animate-pulse motion-reduce:animate-none p-6 sm:p-8 flex flex-col justify-center gap-3 bg-[var(--ps-surface)]">
        <div className="h-7 w-2/3 rounded bg-[var(--ps-surface-tint)]" />
        <div className="h-4 w-1/2 rounded bg-[var(--ps-surface-tint)]" />
        <div className="h-10 w-32 rounded-lg bg-[var(--ps-surface-tint)] mt-4" />
      </section>
    );
  }

  const title = formatReadableDocumentTitle(leadDoc.title, leadDoc.source_url);
  const rawLen = leadDoc.raw_content_length ?? leadDoc.raw_content.length;
  const estMinutes = Math.max(1, Math.ceil(rawLen / 400));
  const subtitleText =
    extractPlainTextPreview(leadDoc.raw_content, 88) ||
    folderName ||
    `书架共 ${totalDocs} 份资料`;

  const percent =
    progress && progress.totalParagraphs > 0
      ? Math.max(4, Math.min(100, Math.round(((progress.paragraphIndex + 1) / progress.totalParagraphs) * 100)))
      : 0;

  return (
    <section
      aria-label="继续阅读"
      className="relative overflow-hidden rounded-[var(--ps-radius-card)] border border-[var(--ps-border)] min-h-[212px] sm:min-h-[236px] flex items-stretch bg-[var(--ps-surface)] hover:border-[var(--ps-border-strong)] hover:shadow-[var(--ps-shadow-md)]"
    >
      <img
        src={heroArtwork}
        alt=""
        aria-hidden="true"
        className="absolute inset-0 w-full h-full object-cover object-right ps-artwork-adaptive pointer-events-none select-none"
      />
      <div className="absolute inset-0 ps-hero-scrim pointer-events-none" aria-hidden="true" />
      <div className="absolute inset-0 bg-[var(--ps-surface)]/55 sm:hidden pointer-events-none" aria-hidden="true" />
      <div className="relative z-10 flex flex-col justify-between p-6 sm:p-8 w-full min-w-0 max-w-[580px]">
        <div className="space-y-2.5 min-w-0">
          <h2 className="font-display text-[22px] sm:text-[28px] font-semibold leading-[1.28] tracking-[-0.015em] text-[var(--ps-ink)] text-balance line-clamp-2 break-words [overflow-wrap:anywhere]">
            <LazyMathText text={title} inline compact />
          </h2>
          <p className="text-[14px] text-[var(--ps-ink-secondary)] leading-[1.55] max-w-[46ch] line-clamp-2 text-pretty break-words [overflow-wrap:anywhere]">
            {subtitleText}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-4 pt-6">
          <button
            type="button"
            onClick={() => onOpenLead(leadDoc.id)}
            className="ps-btn-primary h-10 px-5 text-[14px] motion-safe:transition-transform motion-safe:duration-150 motion-safe:active:scale-[0.985]"
          >
            <span>{progress ? '继续精读' : '开始阅读'}</span>
            <ArrowRight className="w-4 h-4" />
          </button>

          <div className="flex items-center gap-2.5 text-[12.5px] text-[var(--ps-ink-secondary)] tabular-nums">
            <div className="w-24 h-1.5 rounded-full bg-[var(--ps-border-strong)] overflow-hidden">
              <div
                className="h-full rounded-full bg-[var(--ps-accent)] transition-[width] duration-300"
                style={{ width: `${percent}%` }}
              />
            </div>
            <span>已读 {percent}%</span>
            {progress && progress.readSeconds > 0 && (
              <>
                <span className="opacity-50">·</span>
                <span>{formatReadSeconds(progress.readSeconds)}</span>
              </>
            )}
            <span className="opacity-50">·</span>
            <span>约 {estMinutes} 分钟</span>
          </div>
        </div>
      </div>
    </section>
  );
}
