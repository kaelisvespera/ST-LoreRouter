import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DEFAULT_ROUTING, resolveRoutingConfig, saveRoutingRuleEdit, upgradeRoutingConfig } from '../engine/routing_config.js';
import { getRouteCandidates, getRouteKey } from '../engine/rule_router.js';

const legacy = Object.freeze({
    enabled: true,
    api: Object.freeze({ url: 'https://example.invalid/v1', model: 'flash', key: 'fake-legacy-key' }),
    prompt: 'Original instructions',
    historyCount: 0,
    requestTimeoutSec: 18,
    filters: Object.freeze({ City: Object.freeze({
        7: Object.freeze({ enabled: true, condition: '  It is late  ', linked: Object.freeze([12, 'Bridge']) }),
        Library: Object.freeze({ enabled: false, condition: 'ignored' }),
    }) }),
});

test('uses legacy settings by default without exposing the original credential to the UI', () => {
    const current = Object.freeze({ ...DEFAULT_ROUTING });
    const view = resolveRoutingConfig(current, legacy);
    assert.deepEqual(Object.keys(view), ['settings']);
    assert.equal(view.settings.enabled, true);
    assert.equal(view.settings.endpoint, legacy.api.url);
    assert.equal(view.settings.model, legacy.api.model);
    assert.equal(view.settings.historyCount, 0);
    assert.equal(view.settings.timeoutMs, 18000);
    assert.equal(view.settings.prompt, legacy.prompt);
    assert.equal(view.settings.apiKey, '');
    assert.equal(view.settings.hasApiKey, true);
    assert.equal(resolveRoutingConfig(current, legacy, [], { includeLegacyKey: true }).settings.apiKey, legacy.api.key);
    assert.deepEqual(current, DEFAULT_ROUTING);
});

test('looks up old numeric rules and passive links with the native entries', () => {
    const entries = [
        { world: 'City', uid: 7, comment: 'Gate' },
        { world: 'City', uid: 12, comment: 'Guard' },
        { world: 'City', uid: 99, comment: 'Bridge' },
        { world: 'Other', uid: 12, comment: 'Wrong book' },
    ];
    const { settings } = resolveRoutingConfig({}, legacy, entries);
    assert.deepEqual(settings.rules, [
        { book: 'City', name: 'Gate', condition: 'It is late', linked: ['Guard', 'Bridge'] },
        { book: 'City', name: 'Library', condition: 'ignored', linked: [], enabled: false },
    ]);
    const [candidate] = getRouteCandidates(entries, settings.rules);
    assert.equal(candidate.key, getRouteKey('City', 7));
    assert.deepEqual(candidate.linked.map(entry => entry.key), [getRouteKey('City', 12), getRouteKey('City', 99)]);
});

test('keeps deliberate settings from older LoreRouter versions', () => {
    const current = { ...DEFAULT_ROUTING, endpoint: 'https://local.invalid/v1', apiKey: 'fake-local-key' };
    const local = resolveRoutingConfig(current, legacy, [], { includeLegacyKey: true });
    assert.equal(local.settings.apiKey, current.apiKey);
    assert.equal(resolveRoutingConfig({ source: 'local' }, legacy).settings.endpoint, '');
    const inherited = resolveRoutingConfig({ ...current, source: 'legacy', legacyEnabled: false }, legacy);
    assert.equal(inherited.settings.enabled, false);
    assert.equal(inherited.settings.endpoint, legacy.api.url);
    assert.equal(legacy.enabled, true);
});

test('edits inherited model fields and individual rules without writing back to the old plugin', () => {
    const current = upgradeRoutingConfig({});
    const entries = [{ world: 'City', uid: 7, comment: 'Gate' }];
    Object.assign(current, { enabled: false, model: 'new-model', historyCount: 2, timeoutMs: 9000, prompt: 'Edited' });
    saveRoutingRuleEdit(current, { book: 'City', name: 'Gate', condition: 'At midnight', linked: ['Bridge'], enabled: false });
    saveRoutingRuleEdit(current, { book: 'City', name: 'Library' }, true);
    const { settings } = resolveRoutingConfig(current, legacy, entries, { includeLegacyKey: true });
    assert.equal(settings.enabled, false);
    assert.equal(settings.endpoint, legacy.api.url);
    assert.equal(settings.model, 'new-model');
    assert.equal(settings.historyCount, 2);
    assert.equal(settings.timeoutMs, 9000);
    assert.equal(settings.prompt, 'Edited');
    assert.deepEqual(settings.rules, [{ book: 'City', name: 'Gate', condition: 'At midnight', linked: ['Bridge'], enabled: false }]);
    assert.deepEqual(getRouteCandidates(entries, settings.rules), []);
    assert.equal(settings.apiKey, legacy.api.key);
    assert.equal(current.apiKey, undefined);
    assert.equal(legacy.filters.City[7].condition.trim(), 'It is late');

    current.endpoint = 'https://other.invalid/v1';
    assert.equal(resolveRoutingConfig(current, legacy, entries, { includeLegacyKey: true }).settings.apiKey, '');
    current.apiKey = 'replacement-key';
    assert.equal(resolveRoutingConfig(current, legacy, entries).settings.hasApiKey, true);
    assert.equal(resolveRoutingConfig(current, legacy, entries).settings.apiKey, '');
    assert.equal(resolveRoutingConfig(current, legacy, entries, { includeLegacyKey: true }).settings.apiKey, 'replacement-key');
    current.apiKey = '';
    assert.equal(resolveRoutingConfig(current, legacy, entries).settings.hasApiKey, false);
});
