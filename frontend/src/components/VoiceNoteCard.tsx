import { useEffect, useRef, useState } from 'react';
import { motion } from 'motion/react';
import { Mic, Play, Pause, Waves, Disc3 } from 'lucide-react';
import { cn } from '../lib/utils';
import { formatVoiceNoteDuration } from '../lib/voiceNote';

export default function VoiceNoteCard({
  title,
  audioUrl,
  durationSec,
  note,
  isDarkMode,
  preload = 'metadata',
}: {
  title: string;
  audioUrl: string;
  durationSec: number | null;
  note?: string | null;
  isDarkMode: boolean;
  preload?: 'none' | 'metadata';
}) {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [isPlaying, setIsPlaying] = useState(false);

  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) {
      return;
    }

    const handlePlay = () => setIsPlaying(true);
    const handlePause = () => setIsPlaying(false);
    const handleEnded = () => setIsPlaying(false);

    audio.addEventListener('play', handlePlay);
    audio.addEventListener('pause', handlePause);
    audio.addEventListener('ended', handleEnded);

    return () => {
      audio.pause();
      audio.removeEventListener('play', handlePlay);
      audio.removeEventListener('pause', handlePause);
      audio.removeEventListener('ended', handleEnded);
    };
  }, []);

  const handleTogglePlay = async () => {
    const audio = audioRef.current;
    if (!audio) {
      return;
    }

    if (audio.paused) {
      await audio.play();
      return;
    }
    audio.pause();
  };

  return (
    <motion.div
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      className="ps-card mb-8 p-5"
      style={{
        backgroundColor: 'var(--ps-surface)',
        color: 'var(--ps-ink)',
      }}
    >
      <div className="flex items-start gap-4">
        <button
          type="button"
          onClick={() => void handleTogglePlay()}
          aria-label={isPlaying ? '暂停录音' : '播放录音'}
          className="ps-btn-secondary mt-0.5 flex h-12 w-12 shrink-0 p-0"
          style={{
            backgroundColor: 'var(--ps-accent-soft)',
            borderColor: 'color-mix(in srgb, var(--ps-accent) 28%, transparent)',
            color: 'var(--ps-accent)',
          }}
        >
          {isPlaying ? <Pause className="h-5 w-5 fill-current" /> : <Play className="ml-0.5 h-5 w-5 fill-current" />}
        </button>

        <div className="min-w-0 flex-1">
          <div
            className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-[0.16em]"
            style={{ color: 'var(--ps-accent)' }}
          >
            <Mic className="h-3.5 w-3.5" />
            闪录灵感
          </div>
          <h3 className="font-display mt-1 text-base font-semibold leading-snug" style={{ color: 'var(--ps-ink)' }}>
            {title}
          </h3>
          <div className="mt-2 flex flex-wrap items-center gap-1.5 text-xs">
            <span
              className="ps-tag"
              style={{ backgroundColor: 'var(--ps-surface-tint)', color: 'var(--ps-ink-secondary)' }}
            >
              <Disc3 className="h-3 w-3" />
              原始录音
            </span>
            <span
              className="ps-tag tabular-nums"
              style={{ backgroundColor: 'var(--ps-surface-tint)', color: 'var(--ps-ink-secondary)' }}
            >
              <Waves className="h-3 w-3" />
              {formatVoiceNoteDuration(durationSec)}
            </span>
          </div>
          {note ? (
            <p className="mt-2.5 line-clamp-2 text-sm leading-6" style={{ color: 'var(--ps-ink-secondary)' }}>
              {note}
            </p>
          ) : null}
        </div>
      </div>

      <audio
        ref={audioRef}
        src={audioUrl}
        preload={preload}
        controls
        className="mt-4 w-full"
      />
    </motion.div>
  );
}
