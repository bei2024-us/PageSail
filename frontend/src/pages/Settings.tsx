import { motion } from 'motion/react';
import { ArrowLeft, BookOpen, Headphones, MessageCircle, RotateCcw, Sparkles } from 'lucide-react';
import { cn } from '../lib/utils';
import { useAppStore } from '../store/useAppStore';
import {
  FONT_SIZE_MAX,
  FONT_SIZE_MIN,
  LINE_HEIGHT_OPTIONS,
  resolveParagraphSpacingClass,
  resolveReadingWidthClass,
  type ParagraphSpacing,
  type ReadingWidth,
} from '../lib/readingPreferences';
import { ANSWER_LENGTH_OPTIONS, EVIDENCE_DENSITY_OPTIONS } from '../lib/readerQaPreferences';
import { TTS_SPEECH_RATE_OPTIONS, TTS_VOICE_OPTIONS } from '../lib/ttsPreferences';

type SettingsSectionMeta = {
  key: string;
  title: string;
  eyebrow: string;
  description: string;
  icon: typeof BookOpen;
  placeholder: string;
};

const PENDING_SECTIONS: SettingsSectionMeta[] = [
  {
    key: 'feedback',
    title: '反馈',
    eyebrow: 'Feedback',
    description: '对 RAG 命中、问答与网页导入的轻量反馈设置。',
    icon: MessageCircle,
    placeholder: '即将开放：反馈入口偏好（对应泳道 D-Q8），当前可直接在阅读页使用有用 / 无用按钮。',
  },
];
const SHOW_PENDING_SETTINGS = import.meta.env.DEV;

export default function Settings({ onBack }: { onBack: () => void }) {
  const {
    theme,
    readingPreferences,
    updateReadingPreferences,
    resetReadingPreferences,
    readerQaPreferences,
    updateReaderQaPreferences,
    resetReaderQaPreferences,
    ttsPreferences,
    updateTtsPreferences,
    resetTtsPreferences,
  } = useAppStore();
  const isDarkMode = theme === 'dark';

  const segmentClass = (active: boolean) =>
    cn(
      'flex-1 rounded-lg py-1.5 text-xs font-medium transition-colors',
      active
        ? isDarkMode
          ? 'bg-[#2C2C2E] text-gray-100 shadow-sm'
          : 'bg-white text-gray-900 shadow-sm'
        : 'text-gray-500',
    );
  const segmentGroupClass = cn('flex rounded-xl p-1', isDarkMode ? 'bg-gray-800' : 'bg-gray-100');

  return (
    <motion.div
      initial={{ opacity: 0.85 }}
      animate={{ opacity: 1 }}
      transition={{ duration: 0.12 }}
      className={cn(
        'min-h-screen font-sans transition-colors duration-700',
        isDarkMode ? 'bg-[#151518] text-[#E0E0E0]' : 'bg-[#F9F8F6] text-[#2C2C2C]',
      )}
    >
      <header
        className={cn(
          'section-header sticky top-0 z-20 flex items-center justify-between border-b p-6 backdrop-blur-2xl',
          isDarkMode ? 'border-white/5 bg-[#151518]/78' : 'border-black/5 bg-[#F9F8F6]/82',
        )}
      >
        <button
          onClick={onBack}
          className={cn('rounded-full p-2 -ml-2 transition-colors', isDarkMode ? 'hover:bg-white/10' : 'hover:bg-black/5')}
        >
          <ArrowLeft className={cn('h-6 w-6', isDarkMode ? 'text-gray-300' : 'text-gray-600')} />
        </button>
        <div className="text-center">
          <div className={cn('text-[11px] font-medium tracking-[0.3em] uppercase', isDarkMode ? 'text-gray-400' : 'text-gray-500')}>
            Preferences
          </div>
          <h1 className={cn('mt-2 text-lg font-semibold', isDarkMode ? 'text-gray-100' : 'text-gray-900')}>偏好设置</h1>
        </div>
        <div className="w-10" />
      </header>

      <main className="settings-grid mx-auto flex max-w-4xl flex-col gap-6 px-5 pb-16 pt-6">
        <section
          className={cn(
            'rounded-[28px] border p-5 backdrop-blur-xl',
            isDarkMode ? 'border-white/8 bg-[#1C1C1E]/82' : 'border-black/5 bg-white/88',
          )}
        >
          <div className="flex items-start justify-between">
            <div>
              <p className={cn('text-[11px] uppercase tracking-[0.28em]', isDarkMode ? 'text-gray-500' : 'text-gray-400')}>
                Reading
              </p>
              <h2 className={cn('mt-2 text-base font-semibold', isDarkMode ? 'text-gray-100' : 'text-gray-900')}>
                阅读偏好
              </h2>
              <p className={cn('mt-1 text-sm leading-6', isDarkMode ? 'text-gray-400' : 'text-gray-600')}>
                字体大小、行距、段落间距与阅读宽度，仅保存在本机并对所有文章生效。
              </p>
            </div>
            <div
              className={cn(
                'flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl',
                isDarkMode ? 'bg-white/6 text-[#D6BCFA]' : 'bg-[#F4F0FF] text-[#6B46C1]',
              )}
            >
              <BookOpen className="h-5 w-5" />
            </div>
          </div>
          <div className="reading-controls mt-4 space-y-5">
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <span className={cn('text-sm font-medium', isDarkMode ? 'text-gray-300' : 'text-gray-600')}>字号</span>
                <span className={cn('text-xs', isDarkMode ? 'text-gray-500' : 'text-gray-400')}>
                  {readingPreferences.fontSize}px
                </span>
              </div>
              <div className="flex items-center gap-3">
                <span className={cn('text-sm', isDarkMode ? 'text-gray-500' : 'text-gray-400')}>A</span>
                <input
                  type="range"
                  min={FONT_SIZE_MIN}
                  max={FONT_SIZE_MAX}
                  value={readingPreferences.fontSize}
                  onChange={(event) => updateReadingPreferences({ fontSize: Number(event.target.value) })}
                  className="flex-1 h-1.5 bg-gray-200 dark:bg-gray-700 rounded-lg appearance-none cursor-pointer accent-[#6B46C1]"
                />
                <span className={cn('text-lg', isDarkMode ? 'text-gray-500' : 'text-gray-400')}>A</span>
              </div>
            </div>

            <div className="space-y-2">
              <span className={cn('text-sm font-medium', isDarkMode ? 'text-gray-300' : 'text-gray-600')}>行距</span>
              <div className={segmentGroupClass}>
                {LINE_HEIGHT_OPTIONS.map((option, index) => (
                  <button
                    key={option}
                    onClick={() => updateReadingPreferences({ lineHeight: option })}
                    className={segmentClass(readingPreferences.lineHeight === option)}
                  >
                    {['紧凑', '标准', '宽松'][index]}（{option}）
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-2">
              <span className={cn('text-sm font-medium', isDarkMode ? 'text-gray-300' : 'text-gray-600')}>段落密度</span>
              <div className={segmentGroupClass}>
                {(['compact', 'standard', 'relaxed'] as ParagraphSpacing[]).map((option, index) => (
                  <button
                    key={option}
                    onClick={() => updateReadingPreferences({ paragraphSpacing: option })}
                    className={segmentClass(readingPreferences.paragraphSpacing === option)}
                  >
                    {['紧凑', '标准', '宽松'][index]}
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-2">
              <span className={cn('text-sm font-medium', isDarkMode ? 'text-gray-300' : 'text-gray-600')}>阅读宽度</span>
              <div className={segmentGroupClass}>
                {(['standard', 'wide'] as ReadingWidth[]).map((option, index) => (
                  <button
                    key={option}
                    onClick={() => updateReadingPreferences({ readingWidth: option })}
                    className={segmentClass(readingPreferences.readingWidth === option)}
                  >
                    {['标准', '加宽'][index]}
                  </button>
                ))}
              </div>
            </div>

            <div
              className={cn(
                'overflow-x-auto rounded-2xl border px-4 py-4',
                isDarkMode ? 'border-white/6 bg-white/[0.02]' : 'border-black/5 bg-[#FAFAFA]',
              )}
            >
              <div
                className={cn(
                  'mx-auto transition-[max-width,width] duration-300',
                  resolveReadingWidthClass(readingPreferences.readingWidth),
                  readingPreferences.readingWidth === 'standard' ? 'w-[88%]' : 'w-full',
                )}
              >
                <div
                  className={cn(
                    'font-serif tracking-[0.02em] transition-all',
                    resolveParagraphSpacingClass(readingPreferences.paragraphSpacing),
                    isDarkMode ? 'text-gray-300' : 'text-gray-700',
                  )}
                  style={{ fontSize: `${readingPreferences.fontSize}px`, lineHeight: readingPreferences.lineHeight }}
                >
                  <p>阅读像沿着一条安静的小径前行，合适的留白让思绪有停驻的地方。</p>
                  <p>调整段落密度时，这几段文字会真实拉近或散开，帮助你感受阅读节奏。</p>
                  <p>切换阅读宽度，正文容器也会按阅读页的同一规则变宽或变窄。</p>
                </div>
              </div>
            </div>

            <button
              onClick={resetReadingPreferences}
              className={cn(
                'inline-flex items-center gap-2 rounded-full border px-4 py-2 text-xs font-medium transition-colors',
                isDarkMode
                  ? 'border-white/10 bg-white/5 text-gray-300 hover:bg-white/10'
                  : 'border-black/10 bg-white text-gray-600 hover:bg-gray-50',
              )}
            >
              <RotateCcw className="h-3.5 w-3.5" />
              恢复默认排版
            </button>
          </div>
        </section>

        <section
          className={cn(
            'rounded-[28px] border p-5 backdrop-blur-xl',
            isDarkMode ? 'border-white/8 bg-[#1C1C1E]/82' : 'border-black/5 bg-white/88',
          )}
        >
          <div className="flex items-start justify-between">
            <div>
              <p className={cn('text-[11px] uppercase tracking-[0.28em]', isDarkMode ? 'text-gray-500' : 'text-gray-400')}>
                Reader QA
              </p>
              <h2 className={cn('mt-2 text-base font-semibold', isDarkMode ? 'text-gray-100' : 'text-gray-900')}>
                AI 回答偏好
              </h2>
              <p className={cn('mt-1 text-sm leading-6', isDarkMode ? 'text-gray-400' : 'text-gray-600')}>
                控制 Reader 问答的回答长度和证据展开程度，来源行仍会保留。
              </p>
            </div>
            <div
              className={cn(
                'flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl',
                isDarkMode ? 'bg-white/6 text-[#D6BCFA]' : 'bg-[#F4F0FF] text-[#6B46C1]',
              )}
            >
              <Sparkles className="h-5 w-5" />
            </div>
          </div>
          <div className="mt-4 space-y-5">
            <div className="space-y-2">
              <span className={cn('text-sm font-medium', isDarkMode ? 'text-gray-300' : 'text-gray-600')}>回答长度</span>
              <div className={segmentGroupClass}>
                {ANSWER_LENGTH_OPTIONS.map((option) => (
                  <button
                    key={option.value}
                    onClick={() => updateReaderQaPreferences({ answerLength: option.value })}
                    className={segmentClass(readerQaPreferences.answerLength === option.value)}
                    title={option.helper}
                  >
                    {option.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-2">
              <span className={cn('text-sm font-medium', isDarkMode ? 'text-gray-300' : 'text-gray-600')}>证据密度</span>
              <div className={segmentGroupClass}>
                {EVIDENCE_DENSITY_OPTIONS.map((option) => (
                  <button
                    key={option.value}
                    onClick={() => updateReaderQaPreferences({ evidenceDensity: option.value })}
                    className={segmentClass(readerQaPreferences.evidenceDensity === option.value)}
                    title={option.helper}
                  >
                    {option.label}
                  </button>
                ))}
              </div>
            </div>

            <div
              className={cn(
                'rounded-2xl border px-4 py-3 text-sm leading-6',
                isDarkMode ? 'border-white/6 bg-white/[0.02] text-gray-400' : 'border-black/5 bg-[#FAFAFA] text-gray-600',
              )}
            >
              当前：{ANSWER_LENGTH_OPTIONS.find((option) => option.value === readerQaPreferences.answerLength)?.label}
              回答 · {EVIDENCE_DENSITY_OPTIONS.find((option) => option.value === readerQaPreferences.evidenceDensity)?.label}
              证据
            </div>

            <button
              onClick={resetReaderQaPreferences}
              className={cn(
                'inline-flex items-center gap-2 rounded-full border px-4 py-2 text-xs font-medium transition-colors',
                isDarkMode
                  ? 'border-white/10 bg-white/5 text-gray-300 hover:bg-white/10'
                  : 'border-black/10 bg-white text-gray-600 hover:bg-gray-50',
              )}
            >
              <RotateCcw className="h-3.5 w-3.5" />
              恢复默认回答偏好
            </button>
          </div>
        </section>

        <section
          className={cn(
            'rounded-[28px] border p-5 backdrop-blur-xl',
            isDarkMode ? 'border-white/8 bg-[#1C1C1E]/82' : 'border-black/5 bg-white/88',
          )}
        >
          <div className="flex items-start justify-between">
            <div>
              <p className={cn('text-[11px] uppercase tracking-[0.28em]', isDarkMode ? 'text-gray-500' : 'text-gray-400')}>
                TTS & Podcast
              </p>
              <h2 className={cn('mt-2 text-base font-semibold', isDarkMode ? 'text-gray-100' : 'text-gray-900')}>
                朗读与播客
              </h2>
              <p className={cn('mt-1 text-sm leading-6', isDarkMode ? 'text-gray-400' : 'text-gray-600')}>
                语速和音色只影响之后新生成的单篇播客与思想织锦，已生成音频保持原样。
              </p>
            </div>
            <div
              className={cn(
                'flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl',
                isDarkMode ? 'bg-white/6 text-[#D6BCFA]' : 'bg-[#F4F0FF] text-[#6B46C1]',
              )}
            >
              <Headphones className="h-5 w-5" />
            </div>
          </div>
          <div className="mt-4 space-y-5">
            <div className="space-y-2">
              <span className={cn('text-sm font-medium', isDarkMode ? 'text-gray-300' : 'text-gray-600')}>语速</span>
              <div className={segmentGroupClass}>
                {TTS_SPEECH_RATE_OPTIONS.map((option) => (
                  <button
                    key={option.value}
                    onClick={() => updateTtsPreferences({ speechRate: option.value })}
                    className={segmentClass(ttsPreferences.speechRate === option.value)}
                    title={option.helper}
                  >
                    {option.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-2">
              <span className={cn('text-sm font-medium', isDarkMode ? 'text-gray-300' : 'text-gray-600')}>音色</span>
              <div className={segmentGroupClass}>
                {TTS_VOICE_OPTIONS.map((option) => (
                  <button
                    key={option.value}
                    onClick={() => updateTtsPreferences({ voice: option.value })}
                    className={segmentClass(ttsPreferences.voice === option.value)}
                    title={option.helper}
                  >
                    {option.label}
                  </button>
                ))}
              </div>
            </div>

            <div
              className={cn(
                'rounded-2xl border px-4 py-3 text-sm leading-6',
                isDarkMode ? 'border-white/6 bg-white/[0.02] text-gray-400' : 'border-black/5 bg-[#FAFAFA] text-gray-600',
              )}
            >
              当前：{TTS_SPEECH_RATE_OPTIONS.find((option) => option.value === ttsPreferences.speechRate)?.label}
              语速 · {ttsPreferences.voice} 音色
            </div>

            <button
              onClick={resetTtsPreferences}
              className={cn(
                'inline-flex items-center gap-2 rounded-full border px-4 py-2 text-xs font-medium transition-colors',
                isDarkMode
                  ? 'border-white/10 bg-white/5 text-gray-300 hover:bg-white/10'
                  : 'border-black/10 bg-white text-gray-600 hover:bg-gray-50',
              )}
            >
              <RotateCcw className="h-3.5 w-3.5" />
              恢复默认朗读偏好
            </button>
          </div>
        </section>

        {SHOW_PENDING_SETTINGS && PENDING_SECTIONS.map(({ key, title, eyebrow, description, icon: Icon, placeholder }) => (
          <section
            key={key}
            className={cn(
              'rounded-[28px] border p-5 backdrop-blur-xl',
              isDarkMode ? 'border-white/8 bg-[#1C1C1E]/82' : 'border-black/5 bg-white/88',
            )}
          >
            <div className="flex items-start justify-between">
              <div>
                <p className={cn('text-[11px] uppercase tracking-[0.28em]', isDarkMode ? 'text-gray-500' : 'text-gray-400')}>
                  {eyebrow}
                </p>
                <h2 className={cn('mt-2 text-base font-semibold', isDarkMode ? 'text-gray-100' : 'text-gray-900')}>
                  {title}
                </h2>
                <p className={cn('mt-1 text-sm leading-6', isDarkMode ? 'text-gray-400' : 'text-gray-600')}>
                  {description}
                </p>
              </div>
              <div
                className={cn(
                  'flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl',
                  isDarkMode ? 'bg-white/6 text-[#D6BCFA]' : 'bg-[#F4F0FF] text-[#6B46C1]',
                )}
              >
                <Icon className="h-5 w-5" />
              </div>
            </div>
            <div
              className={cn(
                'mt-4 rounded-2xl border px-4 py-3 text-sm leading-6',
                isDarkMode ? 'border-white/6 bg-white/[0.02] text-gray-400' : 'border-black/5 bg-[#FAFAFA] text-gray-600',
              )}
            >
              {placeholder}
            </div>
          </section>
        ))}

        <p className={cn('px-2 text-xs leading-5', isDarkMode ? 'text-gray-500' : 'text-gray-400')}>
          所有偏好仅保存在当前设备（localStorage），不上传云端、不跨设备同步；清除浏览器数据会重置为默认值。
        </p>
      </main>
    </motion.div>
  );
}
