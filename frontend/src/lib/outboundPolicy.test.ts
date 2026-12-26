import assert from 'node:assert/strict';
import test from 'node:test';
import { getOutboundPolicyState, isPassiveCloudBlocked, resetOutboundPolicyForTests, setOutboundPolicyState, subscribeOutboundPolicy } from './outboundPolicy';

test('outbound policy uses safe defaults and blocks immersive reader cloud calls', () => {
    resetOutboundPolicyForTests();
    assert.deepEqual(getOutboundPolicyState(), { activeView: 'home', openMode: 'library', readingMode: 'immersive' });
    assert.equal(isPassiveCloudBlocked(), false);
    setOutboundPolicyState({ activeView: 'reader' });
    assert.equal(isPassiveCloudBlocked(), true);
});
test('outbound policy blocks non-library sessions and notifies subscribers of live state', () => {
    resetOutboundPolicyForTests();
    const seen: string[] = [];
    const unsubscribe = subscribeOutboundPolicy((next) => seen.push(next.openMode));
    setOutboundPolicyState({ openMode: 'temp_view' });
    assert.equal(isPassiveCloudBlocked(), true);
    setOutboundPolicyState({ openMode: 'read_later' });
    assert.deepEqual(seen, ['temp_view', 'read_later']);
    unsubscribe();
    setOutboundPolicyState({ openMode: 'library', activeView: 'home' });
    assert.equal(isPassiveCloudBlocked(), false);
    resetOutboundPolicyForTests();
});
