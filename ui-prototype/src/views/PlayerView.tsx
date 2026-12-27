import { ArrowUpRight, HardDrive, Pause, Play, RotateCcw, RotateCw } from 'lucide-react';
import { usePrototypeStore } from '../store/usePrototypeStore';
import { cn } from '../utils/cn';

const VOICE_PAIRS = [
  '林舟 & 沈知（沉稳对谈）',
  '苏晴 & 陈墨（轻快播客）',
  '单人旁白（学术导读）',
];

function formatTime(s: number) {
  const mins = Math.floor(s / 60);
  const secs = Math.floor(s % 60);
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

export function PlayerView() {
  const {
    tracks,
    activeTrackId,
    playTrack,
    isPlaying,
    togglePlayPause,
    currentTimeSec,
    seekTrack,
    playbackRate,
    setPlaybackRate,
    selectedVoicePair,
    setSelectedVoicePair,
    resolveArtwork,
    openDocument,
  } = usePrototypeStore();

  const track = tracks.find((t) => t.id === activeTrackId) ?? tracks[0];
  const currentSegIndex = Math.max(
    0,
    track.segments.reduce((best, seg, idx) => (seg.timeSec <= currentTimeSec ? idx : best), 0),
  );

  return (
    <div className="max-w-[1160px] mx-auto px-4 sm:px-6 lg:px-10 py-6 lg:py-9 space-y-6">
      {/* Track Switcher */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="font-display text-[24px] font-semibold">伴读与织锦音频</h1>
        <div className="flex flex-wrap gap-2">
          {tracks.map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => playTrack(t.id, false)}
              className={cn(
                'h-8 px-3.5 rounded-full text-[12.5px] font-medium border transition-colors',
                t.id === track.id
                  ? 'border-[var(--ps-accent)] bg-[var(--ps-accent-soft)] text-[var(--ps-accent)]'
                  : 'border-[var(--ps-border)] text-[var(--ps-ink-secondary)] hover:border-[var(--ps-border-strong)]',
              )}
            >
              {t.kind === 'mind_sync' ? '思想织锦' : '单篇伴读'}
            </button>
          ))}
        </div>
      </div>

      {/* Adaptive Split Layout */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left: Cover + Transport */}
        <section className="lg:col-span-5 ps-card p-6 sm:p-7 space-y-6">
          <img
            src={resolveArtwork(track.kind === 'mind_sync' ? 'mindsyncCover' : 'audioCover')}
            alt={track.title}
            className="w-full max-w-[300px] mx-auto aspect-square rounded-[18px] object-cover ps-artwork-adaptive shadow-[var(--ps-shadow-md)]"
          />

          <div className="text-center space-y-1.5">
            <h2 className="font-display text-[21px] font-semibold leading-[1.3]">{track.title}</h2>
            <p className="text-[13.5px] text-[var(--ps-ink-secondary)]">{track.subtitle}</p>
            {track.cachedLocally && (
              <p className="inline-flex items-center gap-1 text-[11.5px] text-[var(--ps-success)] pt-1">
                <HardDrive className="w-3 h-3" /> 已缓存本机（{track.sizeMB} MB · 离线可听）
              </p>
            )}
          </div>

          {/* Scrubber */}
          <div className="space-y-2">
            <input
              type="range"
              min={0}
              max={track.durationSec}
              value={Math.min(currentTimeSec, track.durationSec)}
              onChange={(e) => seekTrack(Number(e.target.value))}
              aria-label="播放进度"
              className="w-full accent-[var(--ps-accent)]"
            />
            <div className="flex justify-between text-[12px] text-[var(--ps-ink-muted)] tabular-nums">
              <span>{formatTime(currentTimeSec)}</span>
              <span>{formatTime(track.durationSec)}</span>
            </div>
          </div>

          {/* Transport */}
          <div className="flex items-center justify-center gap-4">
            <button
              type="button"
              onClick={() => seekTrack(Math.max(0, currentTimeSec - 15))}
              aria-label="后退 15 秒"
              className="grid place-items-center w-11 h-11 rounded-full border border-[var(--ps-border)] text-[var(--ps-ink-secondary)] hover:text-[var(--ps-ink)]"
            >
              <RotateCcw className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={togglePlayPause}
              aria-label={isPlaying ? '暂停' : '播放'}
              className="grid place-items-center w-14 h-14 rounded-full bg-[var(--ps-accent)] text-[var(--ps-accent-ink)] hover:bg-[var(--ps-accent-hover)] transition-colors"
            >
              {isPlaying ? <Pause className="w-6 h-6" /> : <Play className="w-6 h-6 ml-0.5" />}
            </button>
            <button
              type="button"
              onClick={() => seekTrack(Math.min(track.durationSec, currentTimeSec + 15))}
              aria-label="前进 15 秒"
              className="grid place-items-center w-11 h-11 rounded-full border border-[var(--ps-border)] text-[var(--ps-ink-secondary)] hover:text-[var(--ps-ink)]"
            >
              <RotateCw className="w-4 h-4" />
            </button>
          </div>

          {/* Speed & Voice Picker */}
          <div className="pt-4 border-t border-[var(--ps-border)] flex flex-wrap items-center justify-between gap-2 text-[12.5px]">
            <select
              value={selectedVoicePair}
              onChange={(e) => setSelectedVoicePair(e.target.value)}
              aria-label="伴读声线"
              className="h-8 px-2.5 rounded-lg border border-[var(--ps-border)] bg-[var(--ps-surface)] flex-1 min-w-[160px]"
            >
              {VOICE_PAIRS.map((vp) => (
                <option key={vp} value={vp}>
                  {vp}
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={() => setPlaybackRate(playbackRate >= 1.5 ? 1.0 : Number((playbackRate + 0.25).toFixed(2)))}
              className="h-8 px-3 rounded-lg border border-[var(--ps-border)] font-medium tabular-nums"
            >
              {playbackRate}×
            </button>
          </div>
        </section>

        {/* Right: Synchronized Dual-Host Transcript */}
        <section className="lg:col-span-7 ps-card p-5 sm:p-6 space-y-4">
          <div className="flex items-center justify-between gap-2 pb-3 border-b border-[var(--ps-border)]">
            <h3 className="text-[15px] font-semibold">同步双声线文稿</h3>
            <span className="text-[12px] text-[var(--ps-ink-muted)]">双击任意台词回跳原文段落</span>
          </div>
          <div className="space-y-3">
            {track.segments.map((seg, idx) => {
              const active = idx === currentSegIndex;
              return (
                <div
                  key={seg.id}
                  onClick={() => seekTrack(seg.timeSec)}
                  onDoubleClick={() => openDocument(seg.anchorDocId, seg.anchorParagraphId)}
                  className={cn(
                    'p-4 rounded-[12px] border cursor-pointer transition-colors space-y-1.5',
                    active
                      ? 'border-[var(--ps-accent)] bg-[var(--ps-accent-soft)]/60'
                      : 'border-transparent hover:bg-[var(--ps-bg-subtle)]',
                  )}
                >
                  <div className="flex items-center justify-between gap-2 text-[12px]">
                    <span className="font-semibold text-[var(--ps-accent)]">{seg.speaker}</span>
                    <div className="flex items-center gap-3 text-[var(--ps-ink-muted)] tabular-nums">
                      <span>{formatTime(seg.timeSec)}</span>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          openDocument(seg.anchorDocId, seg.anchorParagraphId);
                        }}
                        className="inline-flex items-center gap-0.5 text-[var(--ps-accent)] hover:underline"
                      >
                        原文 <ArrowUpRight className="w-3 h-3" />
                      </button>
                    </div>
                  </div>
                  <p className="text-[15px] leading-[1.7] text-[var(--ps-ink)]">{seg.text}</p>
                </div>
              );
            })}
          </div>
        </section>
      </div>
    </div>
  );
}
