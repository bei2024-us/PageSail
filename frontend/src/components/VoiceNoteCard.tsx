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
      initial={{ opacity: 0, y: 12, scale: 0.98 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      transition={{ type: 'spring', stiffness: 220, damping: 22 }}
      className={cn(
        'mb-8 overflow-hidden rounded-[28px] border shadow-[0_18px_48px_rgba(0,0,0,0.12)] backdrop-blur-2xl',
        isDarkMode ? 'border-white/10 bg-[#1B1D22]/88' : 'border-[#D6DCE8] bg-white/86',
      )}
    >
      <div className="relative p-5">
        <div
          className={cn(
            'absolute inset-0 opacity-80',
            isDarkMode
              ? 'bg-[radial-gradient(circle_at_top_right,rgba(107,70,193,0.3),transparent_34%),linear-gradient(135deg,rgba(255,255,255,0.04),rgba(255,255,255,0))]'
              : 'bg-[radial-gradient(circle_at_top_right,rgba(107,70,193,0.16),transparent_34%),linear-gradient(135deg,rgba(107,70,193,0.05),rgba(255,255,255,0))]',
          )}
        />
        <div className="relative flex items-start gap-4">
          <button
            onClick={() => void handleTogglePlay()}
            className={cn(
              'mt-0.5 flex h-14 w-14 shrink-0 items-center justify-center rounded-2xl border transition-transform hover:scale-[1.03]',
              isDarkMode
                ? 'border-white/10 bg-white/10 text-white'
                : 'border-[#C7D2E2] bg-[#F7F8FB] text-[#2F3B4F]',
            )}
          >
            {isPlaying ? <Pause className="h-5 w-5 fill-current" /> : <Play className="ml-0.5 h-5 w-5 fill-current" />}
          </button>

          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2 text-[11px] font-semibold uppercase tracking-[0.24em] text-[#6B46C1]">
              <Mic className="h-3.5 w-3.5" />
              闪录灵感
            </div>
            <h3 className={cn('mt-2 text-[16px] font-semibold leading-6', isDarkMode ? 'text-gray-100' : 'text-gray-900')}>
              {title}
            </h3>
            <div className={cn('mt-2 flex flex-wrap items-center gap-2 text-xs', isDarkMode ? 'text-gray-400' : 'text-[#5E708B]')}>
              <span className="inline-flex items-center gap-1 rounded-full border border-current/15 px-2.5 py-1">
                <Disc3 className="h-3.5 w-3.5" />
                原始录音
              </span>
              <span className="inline-flex items-center gap-1 rounded-full border border-current/15 px-2.5 py-1">
                <Waves className="h-3.5 w-3.5" />
                {formatVoiceNoteDuration(durationSec)}
              </span>
            </div>
            {note ? (
              <p className={cn('mt-3 line-clamp-2 text-sm leading-6', isDarkMode ? 'text-gray-300' : 'text-[#46576F]')}>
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
          className="relative mt-4 w-full"
        />
      </div>
    </motion.div>
  );
}
