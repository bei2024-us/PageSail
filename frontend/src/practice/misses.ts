import { getOrCreateDeviceUUID } from '../utils/device';
import { schedules, type Example, type Mode } from './simulator';

export type Miss = {input:Example; strategy:number; prediction:string};
const key = (mode:Mode) => 'pagesail.practice.misses.v1:' + getOrCreateDeviceUUID() + ':' + mode;

export function loadMisses(mode:Mode): Miss[] {
  try {
    const data: Miss[] = JSON.parse(localStorage.getItem(key(mode)) || '[]');
    return data.filter(({input, strategy, prediction}) =>
      typeof prediction === 'string' && [0,1,2].includes(strategy) &&
      [0,1,2,3].includes(input.initial) && schedules.includes(input.schedule) &&
      Number.isInteger(input.x) && Array.isArray(input.a) && input.a.length <= 10 &&
      input.a.every((v,i) => Number.isInteger(v) && (i === 0 || v >= input.a[i-1]))
    ).slice(0,8);
  } catch {
    return [];
  }
}

export function updateMisses(mode:Mode, old:Miss[], attempt:Miss, correct:boolean) {
  const rest = old.filter(m => m.strategy !== attempt.strategy ||
    JSON.stringify(m.input) !== JSON.stringify(attempt.input));
  const next = correct ? rest : [attempt,...rest].slice(0,8);
  localStorage.setItem(key(mode),JSON.stringify(next));
  return next;
}
