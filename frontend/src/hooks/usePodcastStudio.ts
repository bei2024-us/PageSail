import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  getPodcastEpisode,
  listPodcastEpisodes,
  planPodcastEpisode,
  synthesizePodcastEpisode,
  updatePodcastEpisodeScript,
} from '../api/podcasts';
import type {
  PodcastDensity,
  PodcastEpisodeItem,
  PodcastHostVoice,
  PodcastLength,
  PodcastMode,
  PodcastScope,
  PodcastSegmentDraftInput,
  PodcastSpeaker,
  PodcastSpeechRate,
} from '../types/podcastStudio';

export type PodcastStudioStep = 'configure' | 'editor' | 'synthesizing' | 'partial_failed' | 'ready';

export interface EditablePodcastDraft extends PodcastSegmentDraftInput {
  localKey: string;
  originalText: string;
  originalSpeaker: PodcastSpeaker;
  cachedReady: boolean;
}

export function createEditableDrafts(episode: PodcastEpisodeItem): EditablePodcastDraft[] {
  return episode.segments.map((seg) => ({
    localKey: seg.segment_id || `seg-${seg.position}`,
    section_title: seg.section_title || '',
    speaker: seg.speaker,
    voice: seg.voice as PodcastHostVoice,
    text: seg.text,
    evidence_refs: Array.isArray(seg.evidence_refs) ? seg.evidence_refs : [],
    originalText: seg.text,
    originalSpeaker: seg.speaker,
    cachedReady: Boolean(seg.cache_hit || seg.status === 'ready'),
  }));
}

export function moveSegmentDraft(
  drafts: EditablePodcastDraft[],
  index: number,
  direction: -1 | 1,
): EditablePodcastDraft[] {
  const target = index + direction;
  if (index < 0 || index >= drafts.length || target < 0 || target >= drafts.length) {
    return drafts;
  }
  const next = drafts.slice();
  const [moved] = next.splice(index, 1);
  next.splice(target, 0, moved);
  return next;
}

export function toggleSegmentSpeaker(speaker: PodcastSpeaker): PodcastSpeaker {
  return speaker === '主持人A' ? '主持人B' : '主持人A';
}

export function estimateLocalCacheStats(drafts: EditablePodcastDraft[]): {
  total: number;
  reused: number;
  needsSynthesis: number;
} {
  let reused = 0;
  for (const draft of drafts) {
    const unchanged =
      draft.text.trim() === draft.originalText.trim() &&
      draft.speaker === draft.originalSpeaker;
    if (draft.cachedReady && unchanged) {
      reused += 1;
    }
  }
  return {
    total: drafts.length,
    reused,
    needsSynthesis: Math.max(0, drafts.length - reused),
  };
}

export function getFailedSegmentIds(episode: PodcastEpisodeItem | null): string[] {
  if (!episode) return [];
  return episode.segments
    .filter((seg) => seg.status === 'failed')
    .map((seg) => seg.segment_id);
}

export interface UsePodcastStudioOptions {
  open: boolean;
  scope: PodcastScope;
  initialDocIds: string[];
  defaultHostA: PodcastHostVoice;
  defaultHostB: PodcastHostVoice;
  defaultSpeechRate: PodcastSpeechRate;
  initialMode?: PodcastMode;
  initialFocusTopic?: string;
}

export function usePodcastStudio(options: UsePodcastStudioOptions) {
  const {
    open,
    scope,
    initialDocIds,
    defaultHostA,
    defaultHostB,
    defaultSpeechRate,
    initialMode = 'overview',
    initialFocusTopic = '',
  } = options;

  const [step, setStep] = useState<PodcastStudioStep>('configure');
  const [mode, setMode] = useState<PodcastMode>(initialMode);
  const [focusTopic, setFocusTopic] = useState(initialFocusTopic);
  const [targetLength, setTargetLength] = useState<PodcastLength>('medium');
  const [density, setDensity] = useState<PodcastDensity>('balanced');
  const [hostA, setHostA] = useState<PodcastHostVoice>(defaultHostA);
  const [hostB, setHostB] = useState<PodcastHostVoice>(defaultHostB);
  const [speechRate, setSpeechRate] = useState<PodcastSpeechRate>(defaultSpeechRate);
  const [selectedDocIds, setSelectedDocIds] = useState<string[]>(initialDocIds);
  const [useLlm, setUseLlm] = useState(true);

  const [episode, setEpisode] = useState<PodcastEpisodeItem | null>(null);
  const [recentEpisodes, setRecentEpisodes] = useState<PodcastEpisodeItem[]>([]);
  const [drafts, setDrafts] = useState<EditablePodcastDraft[]>([]);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const pollTimerRef = useRef<number | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const stopPolling = useCallback(() => {
    if (pollTimerRef.current !== null) {
      window.clearTimeout(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    if (!open) {
      stopPolling();
      abortRef.current?.abort();
      abortRef.current = null;
      return;
    }
    setHostA(defaultHostA);
    setHostB(defaultHostB);
    setSpeechRate(defaultSpeechRate);
    setSelectedDocIds(initialDocIds);
    setMode(initialMode);
    setFocusTopic(initialFocusTopic);
    setError(null);
    setNotice(null);

    const controller = new AbortController();
    abortRef.current = controller;
    const docIdFilter = scope === 'single_doc' && initialDocIds[0] ? initialDocIds[0] : undefined;
    listPodcastEpisodes({ scope, docId: docIdFilter, limit: 5 }, controller.signal)
      .then((items) => {
        if (!controller.signal.aborted) {
          setRecentEpisodes(items);
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setRecentEpisodes([]);
        }
      });

    return () => {
      controller.abort();
      stopPolling();
    };
  }, [open, scope, initialDocIds.join(','), defaultHostA, defaultHostB, defaultSpeechRate, initialMode, initialFocusTopic, stopPolling]);

  const applyEpisode = useCallback((next: PodcastEpisodeItem, nextStep?: PodcastStudioStep) => {
    setEpisode(next);
    setDrafts(createEditableDrafts(next));
    setDirty(false);
    if (nextStep) {
      setStep(nextStep);
      return;
    }
    if (next.status === 'synthesizing') setStep('synthesizing');
    else if (next.status === 'partial_failed') setStep('partial_failed');
    else if (next.status === 'ready') setStep('ready');
    else setStep('editor');
  }, []);

  const schedulePoll = useCallback(
    (episodeId: string) => {
      stopPolling();
      const poll = async () => {
        const controller = new AbortController();
        abortRef.current = controller;
        try {
          const latest = await getPodcastEpisode(episodeId, controller.signal);
          if (controller.signal.aborted) return;
          applyEpisode(latest);
          if (latest.status === 'synthesizing') {
            pollTimerRef.current = window.setTimeout(() => void poll(), 2000);
          }
        } catch (err) {
          if (controller.signal.aborted) return;
          setError(err instanceof Error ? err.message : '同步合成状态失败，请稍后重试');
        }
      };
      pollTimerRef.current = window.setTimeout(() => void poll(), 2000);
    },
    [applyEpisode, stopPolling],
  );

  const generatePlan = useCallback(async () => {
    if (busy) return;
    const docs = scope === 'single_doc' ? initialDocIds.slice(0, 1) : selectedDocIds.slice(0, 5);
    if (docs.length === 0) {
      setError('请至少选择 1 篇源文档');
      return;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const created = await planPodcastEpisode({
        scope,
        source_doc_ids: docs,
        mode,
        focus_topic: focusTopic.trim(),
        target_length: targetLength,
        density,
        host_a: hostA,
        host_b: hostB,
        speech_rate: speechRate,
        use_llm: useLlm,
      });
      applyEpisode(created, 'editor');
      if (created.fallback_reason && useLlm) {
        setNotice(
          created.fallback_reason === 'no_byok_config'
            ? '未配置 BYOK 模型，已自动使用确定性编排引擎生成脚本。'
            : `模型润色暂不可用（${created.fallback_reason}），已自动降级到确定性编排引擎。`,
        );
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '生成大纲与脚本失败');
    } finally {
      setBusy(false);
    }
  }, [busy, scope, initialDocIds, selectedDocIds, mode, focusTopic, targetLength, density, hostA, hostB, speechRate, useLlm, applyEpisode]);

  const loadEpisode = useCallback(
    (target: PodcastEpisodeItem) => {
      setError(null);
      setNotice(null);
      setHostA((target.host_a as PodcastHostVoice) || defaultHostA);
      setHostB((target.host_b as PodcastHostVoice) || defaultHostB);
      setSpeechRate(target.speech_rate || defaultSpeechRate);
      applyEpisode(target, target.status === 'synthesizing' ? 'synthesizing' : 'editor');
      if (target.status === 'synthesizing') {
        schedulePoll(target.episode_id);
      }
    },
    [applyEpisode, defaultHostA, defaultHostB, defaultSpeechRate, schedulePoll],
  );

  const saveScript = useCallback(async (): Promise<PodcastEpisodeItem | null> => {
    if (!episode || busy) return null;
    if (drafts.length === 0) {
      setError('至少保留 1 句播客台词');
      return null;
    }
    const emptyIdx = drafts.findIndex((d) => !d.text.trim());
    if (emptyIdx >= 0) {
      setError(`第 ${emptyIdx + 1} 句台词不能为空`);
      return null;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const updated = await updatePodcastEpisodeScript(episode.episode_id, {
        expected_revision: episode.revision,
        host_a: hostA,
        host_b: hostB,
        speech_rate: speechRate,
        segments: drafts.map((d) => ({
          section_title: d.section_title,
          speaker: d.speaker,
          voice: d.speaker === '主持人A' ? hostA : hostB,
          text: d.text.trim(),
          evidence_refs: d.evidence_refs,
        })),
      });
      applyEpisode(updated, 'editor');
      setNotice(`脚本已保存（v${updated.revision}），复用缓存 ${updated.cache_stats.reused_segments} 段`);
      return updated;
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存脚本失败');
      return null;
    } finally {
      setBusy(false);
    }
  }, [episode, busy, drafts, hostA, hostB, speechRate, applyEpisode]);

  const startSynthesis = useCallback(
    async (opts: { onlyFailed?: boolean } = {}) => {
      if (!episode || busy) return;
      let targetEpisode = episode;
      if (dirty && !opts.onlyFailed) {
        const saved = await saveScript();
        if (!saved) return;
        targetEpisode = saved;
      }
      const failedIds = opts.onlyFailed ? getFailedSegmentIds(targetEpisode) : undefined;
      if (opts.onlyFailed && (!failedIds || failedIds.length === 0)) {
        setError('当前没有需要重试的失败片段');
        return;
      }
      setBusy(true);
      setError(null);
      setNotice(null);
      try {
        const updated = await synthesizePodcastEpisode(targetEpisode.episode_id, {
          segment_ids: failedIds,
        });
        applyEpisode(updated);
        if (updated.status === 'synthesizing') {
          schedulePoll(updated.episode_id);
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : '触发合成失败');
      } finally {
        setBusy(false);
      }
    },
    [episode, busy, dirty, saveScript, applyEpisode, schedulePoll],
  );

  const updateDraft = useCallback((index: number, patch: Partial<PodcastSegmentDraftInput>) => {
    setDrafts((prev) => prev.map((item, idx) => (idx === index ? { ...item, ...patch } : item)));
    setDirty(true);
  }, []);

  const moveDraft = useCallback((index: number, direction: -1 | 1) => {
    setDrafts((prev) => moveSegmentDraft(prev, index, direction));
    setDirty(true);
  }, []);

  const removeDraft = useCallback((index: number) => {
    setDrafts((prev) => (prev.length <= 1 ? prev : prev.filter((_, idx) => idx !== index)));
    setDirty(true);
  }, []);

  const addDraft = useCallback(() => {
    setDrafts((prev) => {
      const nextSpeaker: PodcastSpeaker =
        prev.length > 0 ? toggleSegmentSpeaker(prev[prev.length - 1].speaker) : '主持人A';
      return [
        ...prev,
        {
          localKey: `custom-${Date.now()}-${prev.length}`,
          section_title: '补充讨论',
          speaker: nextSpeaker,
          voice: nextSpeaker === '主持人A' ? hostA : hostB,
          text: '',
          evidence_refs: [],
          originalText: '',
          originalSpeaker: nextSpeaker,
          cachedReady: false,
        },
      ];
    });
    setDirty(true);
  }, [hostA, hostB]);

  const localCacheStats = useMemo(() => estimateLocalCacheStats(drafts), [drafts]);
  const failedSegmentIds = useMemo(() => getFailedSegmentIds(episode), [episode]);

  return {
    step,
    setStep,
    mode,
    setMode,
    focusTopic,
    setFocusTopic,
    targetLength,
    setTargetLength,
    density,
    setDensity,
    hostA,
    setHostA,
    hostB,
    setHostB,
    speechRate,
    setSpeechRate,
    selectedDocIds,
    setSelectedDocIds,
    useLlm,
    setUseLlm,
    episode,
    recentEpisodes,
    drafts,
    dirty,
    busy,
    error,
    notice,
    localCacheStats,
    failedSegmentIds,
    generatePlan,
    loadEpisode,
    saveScript,
    startSynthesis,
    updateDraft,
    moveDraft,
    removeDraft,
    addDraft,
  };
}
