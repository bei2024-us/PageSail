import assert from 'node:assert/strict';
import test from 'node:test';

import { useAppStore } from '../store/useAppStore';
import { applyNavigationTransition, getBackTarget } from './navigation';

test('navigation saves the podcast against its audio document only', async (t) => {
  const previous = useAppStore.getState();
  const requests: string[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    requests.push(url);
    return Response.json({});
  });
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: { setTimeout, clearTimeout, localStorage: { getItem: () => null, setItem: () => {} } },
  });
  t.after(() => {
    Reflect.deleteProperty(globalThis, 'window');
    useAppStore.setState(previous);
  });
  previous.setAudioData('audio', [], { audioKind: 'document', documentId: 'docA', documentPodcastId: 'podcastA' });
  previous.setCurrentReadingDocument({
    id: 'docB', title: 'B', device_uuid: 'device', raw_content: '', created_at: null,
  });
  const back = () => applyNavigationTransition({ from: 'player', to: 'reader', reason: 'history' });
  await back();
  useAppStore.setState({ currentAudioDocumentId: null });
  await back();
  assert.deepEqual(requests, ['/api/v1/documents/docA/podcast/podcastA/progress']);
});

test('restore view navigates back to resources', () => {
  assert.equal(getBackTarget('restore', null), 'resources');
});

test('audio-resources view navigates back to resources', () => {
  assert.equal(getBackTarget('audio-resources', null), 'resources');
});

test('settings view navigates back to home', () => {
  assert.equal(getBackTarget('settings', null), 'home');
});

test('reader and resources views navigate back to home', () => {
  assert.equal(getBackTarget('reader', null), 'home');
  assert.equal(getBackTarget('resources', null), 'home');
  assert.equal(getBackTarget('inbox', null), 'home');
});
