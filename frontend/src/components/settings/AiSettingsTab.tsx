import { RotateCcw, SlidersHorizontal } from 'lucide-react';
import ByokSettingsCard from '../ByokSettingsCard';
import { ANSWER_LENGTH_OPTIONS, EVIDENCE_DENSITY_OPTIONS } from '../../lib/readerQaPreferences';
import type { ReaderQaPreferences } from '../../types/readerQa';
import { cn } from '../../lib/utils';
import { SettingsSectionCard } from './SettingsSectionCard';

export interface AiSettingsTabProps {
  isDarkMode: boolean;
  expandByok?: boolean;
  readerQaPreferences: ReaderQaPreferences;
  updateReaderQaPreferences: (patch: Partial<ReaderQaPreferences>) => void;
  resetReaderQaPreferences: () => void;
}

export function AiSettingsTab({
  isDarkMode,
  expandByok = false,
  readerQaPreferences,
  updateReaderQaPreferences,
  resetReaderQaPreferences,
}: AiSettingsTabProps) {
  const segmentClass = (active: boolean) =>
    cn(
      'min-h-10 flex-1 px-2 text-xs font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ps-accent)]',
      active ? 'ps-btn-primary' : 'ps-btn-ghost',
    );
  const segmentGroupClass =
    'flex gap-1 rounded-[var(--ps-radius-control)] bg-[var(--ps-bg-subtle)] p-1';

  const selectedLength = ANSWER_LENGTH_OPTIONS.find(
    (option) => option.value === readerQaPreferences.answerLength,
  );
  const selectedDensity = EVIDENCE_DENSITY_OPTIONS.find(
    (option) => option.value === readerQaPreferences.evidenceDensity,
  );

  return (
    <div className="space-y-6">
      <SettingsSectionCard
        eyebrow="Reader QA"
        title="AI 回答偏好"
        description="控制阅读页问答的回答长度和证据展开程度，来源行始终保留。"
        saveMode="instant"
        icon={<SlidersHorizontal className="h-5 w-5" />}
      >
        <div className="space-y-5">
          <div className="grid grid-cols-1 gap-5 md:grid-cols-2">
            <div className="space-y-2">
              <span className="text-sm font-medium text-[color:var(--ps-ink-secondary)]">
                回答长度
              </span>
              <div role="group" aria-label="回答长度" className={segmentGroupClass}>
                {ANSWER_LENGTH_OPTIONS.map((option) => (
                  <button
                    key={option.value}
                    type="button"
                    onClick={() => updateReaderQaPreferences({ answerLength: option.value })}
                    aria-pressed={readerQaPreferences.answerLength === option.value}
                    className={segmentClass(readerQaPreferences.answerLength === option.value)}
                  >
                    {option.label}
                  </button>
                ))}
              </div>
              {selectedLength && (
                <p className="text-xs text-[color:var(--ps-ink-muted)]">
                  说明：{selectedLength.helper}
                </p>
              )}
            </div>

            <div className="space-y-2">
              <span className="text-sm font-medium text-[color:var(--ps-ink-secondary)]">
                证据密度
              </span>
              <div role="group" aria-label="证据密度" className={segmentGroupClass}>
                {EVIDENCE_DENSITY_OPTIONS.map((option) => (
                  <button
                    key={option.value}
                    type="button"
                    onClick={() => updateReaderQaPreferences({ evidenceDensity: option.value })}
                    aria-pressed={readerQaPreferences.evidenceDensity === option.value}
                    className={segmentClass(readerQaPreferences.evidenceDensity === option.value)}
                  >
                    {option.label}
                  </button>
                ))}
              </div>
              {selectedDensity && (
                <p className="text-xs text-[color:var(--ps-ink-muted)]">
                  说明：{selectedDensity.helper}
                </p>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--ps-radius-control)] bg-[var(--ps-bg-subtle)] px-4 py-3">
            <p className="text-sm text-[color:var(--ps-ink-secondary)]">
              当前策略：{selectedLength?.label}回答 · {selectedDensity?.label}证据
            </p>
            <button
              type="button"
              onClick={resetReaderQaPreferences}
              className="ps-btn-secondary min-h-10 px-4 py-2 text-xs"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              恢复默认回答偏好
            </button>
          </div>
        </div>
      </SettingsSectionCard>

      <div
        id="settings-section-byok"
        className="scroll-mt-[calc(4.25rem+env(safe-area-inset-top))] lg:scroll-mt-6"
      >
        <ByokSettingsCard isDarkMode={isDarkMode} defaultExpanded={expandByok} />
      </div>
    </div>
  );
}
