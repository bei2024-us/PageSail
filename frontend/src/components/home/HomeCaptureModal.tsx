import { AnimatePresence, motion } from 'motion/react';
import {
  AlertCircle,
  Check,
  Clipboard,
  File as FileIcon,
  Inbox,
  Keyboard,
  Loader2,
  Mic,
  RotateCcw,
  UploadCloud,
  X,
} from 'lucide-react';
import type { Dispatch, ReactNode, RefObject, SetStateAction } from 'react';
import type { CaptureModalTab } from '../../lib/appShellEvents';
import { sharedUrl } from '../../lib/sharedUrl';
import { formatVoiceRecordingTime } from '../../hooks/useHomeVoiceRecorder';
import StatusCard from '../StatusCard';

export type HomeUploadStage =
  | 'idle'
  | 'uploading'
  | 'queued'
  | 'processing'
  | 'ready'
  | 'failed'
  | 'status_unavailable';

export type HomeSelectedFileState = {
  file: File;
  name: string;
  sizeLabel: string;
  taskId?: string;
  docId?: string;
  status: HomeUploadStage;
  ragStatus?: string | null;
  ragWarningMessage?: string | null;
  vectorChunkCount?: number | null;
  errorMessage?: string | null;
};

const CAPTURE_TABS: { key: CaptureModalTab; label: string }[] = [
  { key: 'text', label: '快速笔记' },
  { key: 'link', label: '网页链接' },
  { key: 'file', label: '导入文件' },
  { key: 'voice', label: '语音速记' },
];

const formatFileSize = (size: number): string => {
  if (size < 1024 * 1024) {
    return `${Math.max(1, Math.round(size / 1024))} KB`;
  }
  return `${(size / (1024 * 1024)).toFixed(1)} MB`;
};

export function HomeCaptureModal({
  activeFabPanel,
  setFabPanel,
  isDarkMode,
  explorationOption,
  textDraft,
  setTextDraft,
  textErrorMessage,
  setTextErrorMessage,
  isSavingText,
  handleSaveText,
  linkUrl,
  setLinkUrl,
  linkErrorMessage,
  setLinkErrorMessage,
  isExtractingLink,
  handlePasteLink,
  handleImportLink,
  selectedFile,
  setSelectedFile,
  handleChooseFile,
  handleOpenSelectedFileDocument,
  recordingTime,
  isVoiceRecording,
  setIsVoiceRecording,
  voiceOrbRef,
  resetVoiceDraft,
  stopCurrentVoiceCapture,
  openVoicePanel,
  closeVoicePanel,
  recordedVoiceByteSize,
  getCurrentRecordedSeconds,
  voiceDraft,
  setVoiceDraft,
  voiceErrorMessage,
  setVoiceErrorMessage,
  isSavingVoice,
  handleSaveVoiceDraft,
}: {
  activeFabPanel: CaptureModalTab | null;
  setFabPanel: (panel: CaptureModalTab | null) => void;
  isDarkMode: boolean;
  explorationOption: ReactNode;
  textDraft: string;
  setTextDraft: (value: string) => void;
  textErrorMessage: string | null;
  setTextErrorMessage: (value: string | null) => void;
  isSavingText: boolean;
  handleSaveText: () => void;
  linkUrl: string;
  setLinkUrl: (value: string) => void;
  linkErrorMessage: string | null;
  setLinkErrorMessage: (value: string | null) => void;
  isExtractingLink: boolean;
  handlePasteLink: () => void;
  handleImportLink: () => void;
  selectedFile: HomeSelectedFileState | null;
  setSelectedFile: Dispatch<SetStateAction<HomeSelectedFileState | null>>;
  handleChooseFile: () => void;
  handleOpenSelectedFileDocument: () => void;
  recordingTime: number;
  isVoiceRecording: boolean;
  setIsVoiceRecording: Dispatch<SetStateAction<boolean>>;
  voiceOrbRef: RefObject<HTMLDivElement | null>;
  resetVoiceDraft: () => void;
  stopCurrentVoiceCapture: (clearChunks?: boolean) => void;
  openVoicePanel: () => void;
  closeVoicePanel: () => void;
  recordedVoiceByteSize: number;
  getCurrentRecordedSeconds: () => number;
  voiceDraft: string;
  setVoiceDraft: (value: string) => void;
  voiceErrorMessage: string | null;
  setVoiceErrorMessage: (value: string | null) => void;
  isSavingVoice: boolean;
  handleSaveVoiceDraft: () => void;
}) {
  return (
    <AnimatePresence>
      {activeFabPanel && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.14 }}
          onClick={() => {
            if (activeFabPanel === 'voice') closeVoicePanel();
            else setFabPanel(null);
          }}
          className="fixed inset-0 z-[100] grid place-items-center bg-black/45 p-4 backdrop-blur-[3px]"
        >
          <motion.div
            initial={{ opacity: 0, scale: 0.98, y: 8 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.98, y: 8 }}
            transition={{ duration: 0.16, ease: 'easeOut' }}
            role="dialog"
            aria-modal="true"
            aria-label="采集资料"
            onClick={(e) => e.stopPropagation()}
            className="ps-card-elevated w-full max-w-lg max-h-[88dvh] flex flex-col overflow-hidden"
            style={{
              backgroundColor: 'var(--ps-surface-raised)',
              color: 'var(--ps-ink)',
            }}
          >
            <div
              className="flex items-center justify-between px-5 pt-4 pb-0 border-b"
              style={{ borderColor: 'var(--ps-border)' }}
            >
              <div>
                <h2 className="font-display text-base font-semibold">采集资料</h2>
                <div className="ps-tab-bar mt-2 border-b-0">
                  {CAPTURE_TABS.map((tab) => {
                    const isActive = activeFabPanel === tab.key;
                    return (
                      <button
                        key={tab.key}
                        type="button"
                        data-active={isActive}
                        onClick={() => {
                          if (tab.key === 'voice') openVoicePanel();
                          else {
                            if (activeFabPanel === 'voice') {
                              setIsVoiceRecording(false);
                              stopCurrentVoiceCapture(true);
                            }
                            setFabPanel(tab.key);
                          }
                        }}
                        className="ps-tab"
                      >
                        {tab.label}
                      </button>
                    );
                  })}
                </div>
              </div>
              <button
                type="button"
                aria-label="关闭采集弹窗"
                onClick={() => {
                  if (activeFabPanel === 'voice') closeVoicePanel();
                  else setFabPanel(null);
                }}
                className="ps-btn-ghost h-8 w-8 p-0 self-start"
              >
                <X size={16} />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-5 space-y-4">
              {activeFabPanel === 'text' && (
                <>
                  <textarea
                    autoFocus
                    placeholder="记录稍纵即逝的灵感、摘录或课堂笔记..."
                    value={textDraft}
                    onChange={(event) => {
                      setTextDraft(event.target.value);
                      if (textErrorMessage) setTextErrorMessage(null);
                    }}
                    className="w-full min-h-[180px] rounded-lg border p-3.5 text-base sm:text-[15px] leading-relaxed font-serif outline-none resize-y"
                    style={{
                      backgroundColor: 'var(--ps-bg)',
                      borderColor: 'var(--ps-border-strong)',
                      color: 'var(--ps-ink)',
                    }}
                  />
                  {explorationOption}
                  {textErrorMessage && (
                    <p role="alert" className="text-xs" style={{ color: 'var(--ps-danger)' }}>
                      {textErrorMessage}
                    </p>
                  )}
                  <div className="flex justify-end gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => setFabPanel(null)}
                      className="ps-btn-secondary h-9 px-4 text-sm"
                    >
                      取消
                    </button>
                    <button
                      type="button"
                      onClick={handleSaveText}
                      disabled={isSavingText}
                      className="ps-btn-primary h-9 px-4 text-sm"
                    >
                      {isSavingText ? '保存中…' : '保存至书架'}
                    </button>
                  </div>
                </>
              )}

              {activeFabPanel === 'link' && (
                <>
                  <div className="flex items-center gap-2">
                    <input
                      autoFocus
                      type="text"
                      inputMode="url"
                      value={linkUrl}
                      onChange={(event) => {
                        setLinkUrl(event.target.value);
                        if (linkErrorMessage) setLinkErrorMessage(null);
                      }}
                      placeholder="粘贴网址或输入 www.example.com"
                      className="flex-1 min-w-0 rounded-lg border px-3.5 py-2.5 text-base sm:text-sm outline-none"
                      style={{
                        backgroundColor: 'var(--ps-bg)',
                        borderColor: 'var(--ps-border-strong)',
                        color: 'var(--ps-ink)',
                      }}
                    />
                    <button
                      type="button"
                      onClick={handlePasteLink}
                      aria-label="从剪贴板粘贴"
                      title="粘贴剪贴板"
                      className="ps-btn-secondary h-10 px-3 text-xs shrink-0"
                    >
                      <Clipboard size={15} />
                      <span className="hidden sm:inline">粘贴</span>
                    </button>
                  </div>
                  {explorationOption}
                  {sharedUrl(linkUrl) && !textDraft && (
                    <button
                      type="button"
                      disabled={isExtractingLink}
                      className="text-xs underline underline-offset-4"
                      style={{ color: 'var(--ps-accent)' }}
                      onClick={() => {
                        setTextDraft(linkUrl);
                        setLinkUrl('');
                        setFabPanel('text');
                      }}
                    >
                      只收藏分享文字与链接，不抓取正文
                    </button>
                  )}
                  {linkErrorMessage && (
                    <p role="alert" className="text-xs" style={{ color: 'var(--ps-danger)' }}>
                      {linkErrorMessage}
                    </p>
                  )}
                  <div className="flex justify-end gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => setFabPanel(null)}
                      className="ps-btn-secondary h-9 px-4 text-sm"
                    >
                      取消
                    </button>
                    <button
                      type="button"
                      onClick={handleImportLink}
                      disabled={isExtractingLink}
                      className="ps-btn-primary h-9 px-4 text-sm"
                    >
                      {isExtractingLink ? '解析中…' : '提取并净化内容'}
                    </button>
                  </div>
                </>
              )}

              {activeFabPanel === 'file' && (
                <>
                  {!selectedFile ? (
                    <button
                      type="button"
                      onClick={handleChooseFile}
                      className="w-full min-h-[196px] rounded-xl border border-dashed flex flex-col items-center justify-center gap-3 p-6 text-center transition-colors"
                      style={{
                        borderColor: 'var(--ps-border-strong)',
                        backgroundColor: 'var(--ps-bg-subtle)',
                      }}
                    >
                      <span
                        className="flex h-12 w-12 items-center justify-center rounded-xl"
                        style={{
                          backgroundColor: 'var(--ps-accent-soft)',
                          color: 'var(--ps-accent)',
                        }}
                      >
                        <UploadCloud size={22} />
                      </span>
                      <div>
                        <p className="text-sm font-medium" style={{ color: 'var(--ps-ink)' }}>
                          点击选择本地文件
                        </p>
                        <p className="mt-1 text-xs" style={{ color: 'var(--ps-ink-muted)' }}>
                          支持 PDF、Markdown、Word、TXT 及手写笔记图片（自动 SHA-256 查重）
                        </p>
                      </div>
                    </button>
                  ) : (
                    <div
                      className="rounded-xl border p-5 flex flex-col items-center text-center gap-3"
                      style={{
                        borderColor: 'var(--ps-border)',
                        backgroundColor: 'var(--ps-bg-subtle)',
                      }}
                    >
                      <span
                        className="flex h-12 w-12 items-center justify-center rounded-xl"
                        style={{
                          backgroundColor: 'var(--ps-surface)',
                          color: 'var(--ps-ink-secondary)',
                        }}
                      >
                        <FileIcon size={24} />
                      </span>
                      <div className="min-w-0 max-w-full">
                        <p className="truncate text-sm font-medium" style={{ color: 'var(--ps-ink)' }}>
                          {selectedFile.name}
                        </p>
                        <p className="text-xs mt-0.5" style={{ color: 'var(--ps-ink-muted)' }}>
                          {selectedFile.sizeLabel}
                        </p>
                      </div>
                      <span
                        className="ps-tag"
                        style={{
                          backgroundColor:
                            selectedFile.status === 'failed'
                              ? 'var(--ps-danger-soft)'
                              : selectedFile.status === 'ready'
                                ? 'var(--ps-success-soft)'
                                : selectedFile.status === 'queued'
                                  ? 'var(--ps-warn-soft)'
                                  : 'var(--ps-accent-soft)',
                          color:
                            selectedFile.status === 'failed'
                              ? 'var(--ps-danger)'
                              : selectedFile.status === 'ready'
                                ? 'var(--ps-success)'
                                : selectedFile.status === 'queued'
                                  ? 'var(--ps-warn)'
                                  : 'var(--ps-accent)',
                        }}
                      >
                        {selectedFile.status === 'uploading' && '上传中'}
                        {selectedFile.status === 'queued' && '待同步'}
                        {selectedFile.status === 'processing' && '解析中'}
                        {selectedFile.status === 'ready' && '解析完成'}
                        {selectedFile.status === 'failed' && '解析失败'}
                        {selectedFile.status === 'status_unavailable' && '任务状态未知'}
                      </span>

                      {selectedFile.status !== 'ready' && selectedFile.errorMessage ? (
                        <div className="w-full text-left">
                          <StatusCard
                            isDarkMode={isDarkMode}
                            tone="danger"
                            icon={<AlertCircle className="w-4 h-4" />}
                            title={selectedFile.status === 'status_unavailable' ? '任务状态查询暂停' : '文件解析失败'}
                            description={selectedFile.errorMessage}
                            actionLabel={selectedFile.status === 'status_unavailable' ? '重新查询' : '重新选择文件'}
                            onAction={() =>
                              setSelectedFile((current) =>
                                current?.status === 'status_unavailable'
                                  ? { ...current, status: 'processing', errorMessage: null }
                                  : null,
                              )
                            }
                          />
                        </div>
                      ) : selectedFile.status === 'ready' && selectedFile.errorMessage ? (
                        <div className="w-full text-left">
                          <StatusCard
                            isDarkMode={isDarkMode}
                            tone="accent"
                            icon={<AlertCircle className="w-4 h-4" />}
                            title="文档解析完成，正文暂未同步"
                            description={selectedFile.errorMessage}
                            actionLabel="重试打开"
                            onAction={handleOpenSelectedFileDocument}
                          />
                        </div>
                      ) : selectedFile.ragWarningMessage ? (
                        <div className="w-full text-left">
                          <StatusCard
                            isDarkMode={isDarkMode}
                            tone="accent"
                            icon={<AlertCircle className="w-4 h-4" />}
                            title="文档可读，暂未加入知识库"
                            description={selectedFile.ragWarningMessage}
                            details={[
                              '可以先进入阅读器查看正文。',
                              'RAG 联想和 AI 问答暂时不会召回这篇文档。',
                            ]}
                            actionLabel="进入阅读器"
                            onAction={handleOpenSelectedFileDocument}
                          />
                        </div>
                      ) : selectedFile.status === 'ready' ? (
                        <button
                          type="button"
                          onClick={handleOpenSelectedFileDocument}
                          className="ps-btn-primary h-9 px-5 text-sm w-full"
                        >
                          进入阅读器
                        </button>
                      ) : (
                        <button
                          type="button"
                          disabled
                          className="ps-btn-secondary h-9 px-5 text-sm w-full"
                        >
                          {selectedFile.status === 'uploading' || selectedFile.status === 'processing' ? (
                            <>
                              <Loader2 className="w-4 h-4 animate-spin" />
                              解析中…
                            </>
                          ) : selectedFile.status === 'queued' ? (
                            <>
                              <Inbox className="w-4 h-4" />
                              已加入待同步队列
                            </>
                          ) : (
                            <>
                              <Check className="w-4 h-4" />
                              已完成，正在进入阅读器
                            </>
                          )}
                        </button>
                      )}
                    </div>
                  )}
                  {explorationOption}
                </>
              )}

              {activeFabPanel === 'voice' && (
                <div className="space-y-4">
                  <div
                    className="rounded-xl border p-5 flex flex-col items-center gap-4"
                    style={{
                      borderColor: 'var(--ps-border)',
                      backgroundColor: 'var(--ps-bg-subtle)',
                    }}
                  >
                    <div
                      className="font-mono-data text-2xl font-medium tracking-wider"
                      style={{ color: 'var(--ps-ink)' }}
                    >
                      {formatVoiceRecordingTime(recordingTime)}
                    </div>

                    <div ref={voiceOrbRef} className="voice-orb relative flex items-center justify-center w-28 h-28">
                      <span aria-hidden="true" className="voice-wave" />
                      <span aria-hidden="true" className="voice-wave voice-wave-inner" />
                      <div
                        className="relative w-14 h-14 rounded-full flex items-center justify-center border"
                        style={{
                          backgroundColor: 'var(--ps-accent-soft)',
                          borderColor: 'var(--ps-accent)',
                          color: 'var(--ps-accent)',
                        }}
                      >
                        <Mic className="w-6 h-6" />
                      </div>
                    </div>

                    <div className="flex items-center gap-3">
                      <button
                        type="button"
                        onClick={resetVoiceDraft}
                        aria-label="重录"
                        className="ps-btn-secondary h-9 w-9 p-0"
                      >
                        <RotateCcw className="w-4 h-4" />
                      </button>
                      <button
                        type="button"
                        onClick={() => setIsVoiceRecording((prev) => !prev)}
                        aria-label={isVoiceRecording ? '暂停录音' : '继续录音'}
                        className="ps-btn-primary h-11 px-5 text-sm"
                      >
                        {isVoiceRecording ? '暂停' : '继续录制'}
                      </button>
                      <button
                        type="button"
                        onClick={() => setIsVoiceRecording(false)}
                        aria-label="转文字输入"
                        className="ps-btn-secondary h-9 w-9 p-0"
                      >
                        <Keyboard className="w-4 h-4" />
                      </button>
                    </div>
                    <p className="text-xs" style={{ color: 'var(--ps-ink-muted)' }}>
                      {isVoiceRecording ? '正在聆听…' : '已暂停，可继续录制或直接保存'}
                    </p>
                  </div>

                  {recordedVoiceByteSize > 0 && (
                    <div
                      className="rounded-lg border px-3 py-2 text-xs"
                      style={{
                        backgroundColor: 'var(--ps-success-soft)',
                        borderColor: 'color-mix(in srgb, var(--ps-success) 25%, transparent)',
                        color: 'var(--ps-success)',
                      }}
                    >
                      已录制 {formatVoiceRecordingTime(getCurrentRecordedSeconds())}，约 {formatFileSize(recordedVoiceByteSize)}。联网后可直接上传为语音速记。
                    </div>
                  )}

                  <textarea
                    value={voiceDraft}
                    onChange={(event) => {
                      setVoiceDraft(event.target.value);
                      if (voiceErrorMessage) setVoiceErrorMessage(null);
                    }}
                    placeholder={recordedVoiceByteSize > 0 ? '可选补充一句备注，便于后续识别这段录音…' : '输入语音转写内容（兜底模式）…'}
                    className="w-full h-24 resize-none rounded-lg border p-3 text-base sm:text-sm outline-none"
                    style={{
                      backgroundColor: 'var(--ps-bg)',
                      borderColor: 'var(--ps-border-strong)',
                      color: 'var(--ps-ink)',
                    }}
                  />
                  {voiceErrorMessage && (
                    <p role="alert" className="text-xs" style={{ color: 'var(--ps-danger)' }}>
                      {voiceErrorMessage}
                    </p>
                  )}
                  <div className="flex justify-end gap-2">
                    <button
                      type="button"
                      onClick={closeVoicePanel}
                      className="ps-btn-secondary h-9 px-4 text-sm"
                    >
                      取消
                    </button>
                    <button
                      type="button"
                      onClick={handleSaveVoiceDraft}
                      disabled={isSavingVoice}
                      className="ps-btn-primary h-9 px-4 text-sm"
                    >
                      {isSavingVoice ? '保存中…' : recordedVoiceByteSize > 0 ? '上传录音并保存' : '保存为语音速记'}
                    </button>
                  </div>
                </div>
              )}
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
