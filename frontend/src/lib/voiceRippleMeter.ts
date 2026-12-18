/** Measures the recorder's existing stream without sending audio to the speakers. */
export function startVoiceRippleMeter(stream: MediaStream, orb: HTMLElement): () => void {
  let context: AudioContext | undefined;
  let timer: number | undefined;
  const stop = () => {
    window.clearInterval(timer);
    orb.style.removeProperty('--voice-level');
    if (context && context.state !== 'closed') void context.close().catch(() => {});
  };

  try {
    context = new AudioContext();
    const analyser = context.createAnalyser();
    analyser.fftSize = 1024;
    context.createMediaStreamSource(stream).connect(analyser);
    if (context.state === 'suspended') void context.resume().catch(() => {});
    const samples = new Float32Array(analyser.fftSize);
    let level = 0;
    timer = window.setInterval(() => {
      analyser.getFloatTimeDomainData(samples);
      let sum = 0;
      for (const sample of samples) sum += sample * sample;
      const rms = Math.sqrt(sum / samples.length);
      // Ignore the noise floor and reach full emphasis around -14 dBFS.
      const target = Math.min(1, Math.max(0, (rms - 0.015) / 0.185));
      level += (target - level) * (target > level ? 0.55 : 0.22);
      orb.style.setProperty('--voice-level', level.toFixed(2));
    }, 60);
  } catch {
    // Visualization is optional. Keep the recorder running on unsupported WebViews.
    stop();
  }
  return stop;
}
