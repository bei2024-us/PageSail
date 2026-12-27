import { ArrowRight, BookOpen, Compass, Plus } from 'lucide-react';
import type { DocumentItem } from '../../types/document';
import { formatReadableDocumentTitle } from '../../lib/documentTitle';
import { formatReadSeconds, type ReadingProgressEntry } from '../../offline/readingProgress';
import { getArtworkPath, type AestheticId } from '../../lib/aestheticPreferences';
import { MathRichText } from '../MathRichText';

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
          <div className="md:col-span-7 p-6 sm:p-8">
            <p
              className="text-[11px] font-medium uppercase tracking-[0.18em]"
              style={{ color: 'var(--ps-accent)' }}
            >
              我的书架
            </p>
            <h2
              className="font-display mt-2 text-2xl sm:text-[28px] font-semibold tracking-tight text-balance"
              style={{ color: 'var(--ps-ink)' }}
            >
              留下想再读的内容
            </h2>
            <p
              className="mt-2.5 max-w-[46ch] text-sm leading-relaxed"
              style={{ color: 'var(--ps-ink-secondary)' }}
            >
              导入 PDF、网页链接、文字笔记或语音速记。所有内容支持离线缓存、原文定位与端侧 MiniLM 混合检索。
            </p>
            <div className="mt-5 flex flex-wrap items-center gap-2.5">
              <button
                type="button"
                onClick={onStartCapture}
                className="ps-btn-primary h-9 px-4 text-sm"
              >
                <Plus size={15} />
                <span>采集第一份资料</span>
              </button>
              <button
                type="button"
                onClick={onOpenExplore}
                className="ps-btn-secondary h-9 px-3.5 text-sm"
              >
                <Compass size={15} />
                <span>浏览知识探索</span>
              </button>
            </div>
          </div>
          <div className="md:col-span-5 h-44 md:h-full min-h-[180px] relative overflow-hidden">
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
      <section className="ps-card h-[196px] animate-pulse motion-reduce:animate-none p-6 sm:p-8 flex flex-col justify-center gap-3">
        <div className="h-3 w-20 rounded" style={{ backgroundColor: 'var(--ps-surface-tint)' }} />
        <div className="h-7 w-2/3 rounded" style={{ backgroundColor: 'var(--ps-surface-tint)' }} />
        <div className="h-4 w-1/3 rounded" style={{ backgroundColor: 'var(--ps-surface-tint)' }} />
      </section>
    );
  }

  const title = formatReadableDocumentTitle(leadDoc.title, leadDoc.source_url);
  const metaParts: string[] = [];
  if (progress) {
    if (progress.totalParagraphs > 0) {
      metaParts.push(
        `第 ${Math.min(progress.paragraphIndex + 1, progress.totalParagraphs)} / ${progress.totalParagraphs} 段`,
      );
    } else {
      metaParts.push(`第 ${progress.paragraphIndex + 1} 段`);
    }
    if (progress.readSeconds > 0) {
      metaParts.push(`累计 ${formatReadSeconds(progress.readSeconds)}`);
    }
  } else if (folderName) {
    metaParts.push(folderName);
  } else {
    metaParts.push(`书架共 ${totalDocs} 份资料`);
  }

  const percent =
    progress && progress.totalParagraphs > 0
      ? Math.max(4, Math.min(100, Math.round(((progress.paragraphIndex + 1) / progress.totalParagraphs) * 100)))
      : null;

  return (
    <section
      className="ps-card relative overflow-hidden group"
      style={{ backgroundColor: 'var(--ps-surface-raised)' }}
    >
      <img
        src={heroArtwork}
        alt=""
        aria-hidden="true"
        className="ps-artwork-adaptive pointer-events-none absolute inset-0 h-full w-full object-cover object-right transition-transform duration-700 ease-out group-hover:scale-[1.015]"
      />
      <div className="ps-hero-scrim pointer-events-none absolute inset-0" aria-hidden="true" />

      <div className="relative z-10 flex flex-col justify-between gap-5 p-6 sm:p-8 min-h-[196px]">
        <div className="max-w-xl">
          <div className="flex items-center gap-2">
            <span
              className="ps-tag"
              style={{
                backgroundColor: 'var(--ps-accent-soft)',
                color: 'var(--ps-accent)',
              }}
            >
              <BookOpen size={12} />
              {progress ? '继续阅读' : '近期收录'}
            </span>
            {folderName && (
              <span
                className="text-xs"
                style={{ color: 'var(--ps-ink-muted)' }}
              >
                {folderName}
              </span>
            )}
          </div>

          <h2
            className="font-display mt-3 text-xl sm:text-[26px] font-semibold leading-snug tracking-tight text-balance line-clamp-2"
            style={{ color: 'var(--ps-ink)' }}
          >
            <MathRichText text={title} inline compact />
          </h2>

          <p
            className="mt-2 text-xs sm:text-[13px] tabular-nums"
            style={{ color: 'var(--ps-ink-secondary)' }}
          >
            {metaParts.join(' · ')}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={() => onOpenLead(leadDoc.id)}
            className="ps-btn-primary h-9 px-4 text-sm"
          >
            <span>{progress ? '接着读' : '开始阅读'}</span>
            <ArrowRight size={15} />
          </button>

          {percent !== null && (
            <div className="flex items-center gap-2 min-w-[140px]">
              <div
                className="h-1.5 flex-1 overflow-hidden rounded-full"
                style={{ backgroundColor: 'var(--ps-border-strong)' }}
              >
                <div
                  className="h-full rounded-full transition-[width] duration-300"
                  style={{ width: `${percent}%`, backgroundColor: 'var(--ps-accent)' }}
                />
              </div>
              <span
                className="text-[11px] font-medium tabular-nums"
                style={{ color: 'var(--ps-ink-secondary)' }}
              >
                {percent}%
              </span>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
