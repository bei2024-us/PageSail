import type { OpenMode, ReadingMode } from './readerRagLocalFirst';

export type OutboundPolicyState = {
  activeView: string;
  openMode: OpenMode;
  readingMode: ReadingMode;
};

type OutboundPolicyPatch = Partial<OutboundPolicyState>;
type OutboundPolicyListener = (state: OutboundPolicyState, previous: OutboundPolicyState) => void;

let state: OutboundPolicyState = {
  activeView: 'home',
  openMode: 'library',
  readingMode: 'immersive',
};
const listeners = new Set<OutboundPolicyListener>();

export const getOutboundPolicyState = (): OutboundPolicyState => ({ ...state });

export function setOutboundPolicyState(patch: OutboundPolicyPatch): void {
  const previous = state;
  state = { ...state, ...patch };
  if (state.activeView === previous.activeView && state.openMode === previous.openMode && state.readingMode === previous.readingMode) return;
  for (const listener of listeners) listener({ ...state }, { ...previous });
}

export function subscribeOutboundPolicy(listener: OutboundPolicyListener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function isPassiveCloudBlocked(): boolean {
  return state.openMode !== 'library' || (state.activeView === 'reader' && state.readingMode === 'immersive');
}

export function resetOutboundPolicyForTests(): void {
  state = { activeView: 'home', openMode: 'library', readingMode: 'immersive' };
  listeners.clear();
}
