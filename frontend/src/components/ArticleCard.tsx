import React from 'react';
import { motion } from 'motion/react';
import { File as FileIcon, FileText, Link, MoreHorizontal, Sparkles } from 'lucide-react';
import { cn } from '../lib/utils';
import { getParseStatusLabel } from '../lib/documentReadiness';
import { MathRichText } from './MathRichText';

export interface Article {
  id: string | number;
  title: string;
  time: string;
  summary: string;
  ai: boolean;
  category: string;
  parseStatus?: string | null;
}

interface ArticleCardProps {
  key?: string | number;
  article: Article;
  isDarkMode: boolean;
  onClick: () => void;
  onManage?: (anchor: DOMRect) => void;
}

const getCategoryMeta = (category: string) => {
  switch (category) {
    case '链接类':
      return {
        label: '链接',
        Icon: Link,
        marker: 'bg-[#14B8A6]',
        darkPill: 'border-[#5EEAD4]/20 bg-[#2DD4BF]/10 text-[#A7F3D0]',
        lightPill: 'border-[#99F6E4] bg-[#ECFDF5]/85 text-[#0F766E]',
      };
    case '文件类':
      return {
        label: '文件',
        Icon: FileIcon,
        marker: 'bg-[#818CF8]',
        darkPill: 'border-[#A5B4FC]/20 bg-[#818CF8]/10 text-[#C7D2FE]',
        lightPill: 'border-[#C7D2FE] bg-[#EEF2FF]/85 text-[#4F46E5]',
      };
    default:
      return {
        label: '文本',
        Icon: FileText,
        marker: 'bg-[#8B5CF6]',
        darkPill: 'border-[#D6BCFA]/20 bg-[#6B46C1]/10 text-[#D6BCFA]',
        lightPill: 'border-[#E9D5FF] bg-[#F6F0FF]/85 text-[#6B46C1]',
      };
  }
};

export default function ArticleCard({ article, isDarkMode, onClick, onManage }: ArticleCardProps) {
  const categoryMeta = getCategoryMeta(article.category);
  const CategoryIcon = categoryMeta.Icon;
  const normalizedStatus = article.parseStatus?.trim().toLowerCase() || '';
  const statusLabel = getParseStatusLabel(article.parseStatus);

  return (
    <motion.div
      whileTap={{ scale: 0.97 }}
      onClick={onClick}
      className={cn(
        "relative overflow-hidden rounded-[22px] border p-4 shadow-[0_10px_28px_rgba(15,23,42,0.05)]",
        "flex flex-col cursor-pointer transition-colors duration-700 h-auto",
        isDarkMode
          ? "border-white/8 bg-[#1C1C1E]/90 hover:bg-[#222328]/90"
          : "border-[#E6EAF2] bg-white/90 hover:bg-white"
      )}
    >
      <div
        className={cn(
          "pointer-events-none absolute inset-0 opacity-75",
          isDarkMode
            ? "bg-[radial-gradient(circle_at_top_right,rgba(123,97,255,0.14),transparent_34%)]"
            : "bg-[radial-gradient(circle_at_top_right,rgba(107,70,193,0.09),transparent_34%)]"
        )}
      />
      <div className={cn("absolute left-0 top-5 bottom-5 w-[3px] rounded-r-full opacity-80", categoryMeta.marker)} />
      <div className="absolute top-3 right-3 z-20 flex items-center gap-1">
        {article.ai && (
          <Sparkles className="w-3.5 h-3.5 text-[#6B46C1]" />
        )}
        {onManage && (
          <button
            type="button"
            aria-label="管理文章"
            onClick={(event) => {
              event.stopPropagation();
              onManage(event.currentTarget.getBoundingClientRect());
            }}
            className={cn(
              "flex h-7 w-7 items-center justify-center rounded-full transition-colors",
              isDarkMode ? "text-gray-400 hover:bg-white/8 hover:text-gray-100" : "text-gray-400 hover:bg-black/5 hover:text-gray-700"
            )}
          >
            <MoreHorizontal className="h-4 w-4" />
          </button>
        )}
      </div>
      <div className="relative z-10 flex flex-col gap-1.5">
        <div className="flex min-h-[22px] flex-wrap items-center gap-2 pr-6">
          <span
            className={cn(
              "inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-semibold",
              isDarkMode ? categoryMeta.darkPill : categoryMeta.lightPill
            )}
          >
            <CategoryIcon className="h-3 w-3 stroke-[1.8]" />
            {categoryMeta.label}
          </span>
          {statusLabel && (
            <span className={cn(
              "inline-flex rounded-full border px-2 py-0.5 text-[10px] font-semibold",
              normalizedStatus === 'error'
                ? (isDarkMode ? "border-red-300/30 text-red-200 bg-red-500/10" : "border-red-200 text-red-600 bg-red-50")
                : (isDarkMode ? "border-amber-300/30 text-amber-200 bg-amber-500/10" : "border-amber-200 text-amber-700 bg-amber-50"),
            )}>
              {statusLabel}
            </span>
          )}
        </div>
        <h2
          className={cn(
            "font-bold text-[15px] leading-[1.4] pr-5 transition-colors duration-700",
            isDarkMode ? "text-gray-100" : "text-gray-900"
          )}
        >
          <MathRichText text={article.title} inline compact />
        </h2>
        <span
          className={cn(
            "text-[11px] font-medium uppercase tracking-wider transition-colors duration-700",
            isDarkMode ? "text-gray-500" : "text-gray-400"
          )}
        >
          {article.time} read
        </span>
        <p
          className={cn(
            "text-[12px] line-clamp-2 leading-relaxed mt-0.5 transition-colors duration-700",
            isDarkMode ? "text-gray-400" : "text-gray-500"
          )}
        >
          {article.summary}
        </p>
      </div>
    </motion.div>
  );
}
