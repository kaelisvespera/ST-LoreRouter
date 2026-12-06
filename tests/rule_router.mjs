import assert from 'node:assert/strict';
import test from 'node:test';
import {
    applyRouteToWorldInfo,
    buildRouteDecision,
    getRouteCandidates,
    getRouteKey,
    requestRouteSelection,
} from '../engine/rule_router.js';

const entry = (uid, comment, fields = {}) => ({
    world: 'City', uid, comment, key: [], constant: false, disable: false, ...fields,
});
const rule = (name, condition, linked = [], book = 'City') => ({ book, name, condition, linked });

test('finds exact enabled entries, including those without native keywords', () => {
    const archive = entry(0, 'Archive');
    const candidates = getRouteCandidates([
        archive,
        { ...archive, uid: '0' },
        entry(1, 'Archive', { world: 'Forest' }),
        entry(2, 'Disabled', { disable: true }),
        entry(3, 'Mismatched'),
        entry(4, 'Blank condition'),
    ], [
        rule('Archive', '  The archive is open.  '),
        rule('Archive', 'Duplicate record.'),
        rule('Disabled', 'A condition.'),
        rule('mismatched', 'A condition.'),
        rule('Blank condition', '   '),
        rule('Archive', 'A condition.', [], 'city'),
        rule('Unmatched', 'A condition.'),
    ]);

    assert.deepEqual(candidates, [{
        book: 'City', name: 'Archive', condition: 'The archive is open.', key: getRouteKey('City', 0), linked: [],
    }]);
});

test('keeps direct links within the same book and hides other managed entries', () => {
    const candidates = getRouteCandidates([
        entry(1, 'Archive'),
        entry(2, 'Map'),
        entry(3, 'Letter'),
        entry(4, 'Logbook'),
        entry(5, 'Disabled map', { disable: true }),
        entry(2, 'Map', { world: 'Forest' }),
    ], [
        rule('Archive', 'Open.', ['Map', 'Map', 'map', 'Logbook', 'Disabled map']),
        rule('Map', 'Found.', ['Letter']),
    ]);

    const decision = buildRouteDecision(candidates, [1]);
    assert.deepEqual(decision, {
        allowedKeys: new Set([1, 2, 4].map(uid => getRouteKey('City', uid))),
        deniedKeys: new Set([getRouteKey('City', 3)]),
        kept: ['Archive'],
        linked: ['Map', 'Logbook'],
        hidden: ['Letter'],
    });

    const independentSelection = buildRouteDecision(candidates, [2]);
    assert.deepEqual(independentSelection.kept, ['Map']);
    assert.deepEqual(independentSelection.linked, ['Letter']);
    assert.deepEqual(independentSelection.hidden, ['Archive', 'Logbook']);

    const bothSelected = buildRouteDecision(candidates, [1, 2]);
    assert.deepEqual(bothSelected.kept, ['Archive', 'Map']);
    assert.deepEqual(bothSelected.linked, ['Logbook', 'Letter']);
    assert.deepEqual(bothSelected.hidden, []);

    const noneSelected = buildRouteDecision(candidates, []);
    assert.deepEqual(noneSelected.allowedKeys, new Set());
    assert.deepEqual(noneSelected.hidden, ['Archive', 'Map', 'Logbook', 'Letter']);
});

test('applies the decision to native scan copies with exact identity and preserves entry fields', () => {
    const archive = entry(1, 'Archive', { position: 4, sticky: 2, selective: true, keysecondary: ['library'] });
    const map = entry(2, 'Map', { key: ['map'], constant: true });
    const otherBook = entry(1, 'Archive', { world: 'Forest' });
    const candidates = getRouteCandidates([archive, map, otherBook], [rule('Archive', 'Open.'), rule('Map', 'Found.')]);
    const payload = {
        globalLore: [{ ...archive, uid: '1' }],
        characterLore: [{ ...map }],
        chatLore: [{ ...map }, { ...otherBook }],
        personaLore: [{ ...archive, disable: true }, { ...archive }],
        unusedLore: [{ ...archive }],
    };

    applyRouteToWorldInfo(payload, buildRouteDecision(candidates, [1]));

    assert.deepEqual(payload.globalLore, [{ ...archive, uid: '1', constant: true }]);
    assert.deepEqual(payload.characterLore, [{ ...map, disable: true }]);
    assert.deepEqual(payload.chatLore, [{ ...map, disable: true }, otherBook]);
    assert.deepEqual(payload.personaLore, [{ ...archive, disable: true }, { ...archive, constant: true }]);
    assert.deepEqual(payload.unusedLore, [archive]);
    assert.equal(archive.constant, false);
    assert.equal(map.disable, false);
    assert.notEqual(getRouteKey('a,b', 'c'), getRouteKey('a', 'b,c'));
});

const promptCandidates = getRouteCandidates([entry(1, 'Archive'), entry(2, 'Map')], [
    rule('Archive', 'The archive is open.'),
    rule('Map', 'The map has been found.'),
]);

test('sends numbered conditions and the configured chat context with settings and signal', async () => {
    const settings = { historyCount: 2, model: 'route-model', prompt: 'Use only explicit scene facts.' };
    const { signal } = new AbortController();
    const result = await requestRouteSelection({
        candidates: promptCandidates,
        settings,
        signal,
        messages: [
            { role: 'assistant', content: 'Earlier scene' },
            { is_user: true, mes: 'Earlier user input' },
            { role: 'assistant', content: 'The archive opens' },
            { is_user: false, mes: 'There is a map inside' },
            { is_system: true, mes: 'Omitted system message' },
            { is_user: true, mes: 'I take the map' },
        ],
        request: async ({ messages, settings: forwardedSettings, signal: forwardedSignal }) => {
            assert.strictEqual(forwardedSettings, settings);
            assert.strictEqual(forwardedSignal, signal);
            assert.equal(messages[0].role, 'system');
            assert.match(messages[0].content, /^Use only explicit scene facts\./);
            assert.match(messages[0].content, /\{"启用":\[\]\}/);
            assert.equal(messages[1].role, 'user');
            assert.deepEqual(JSON.parse(messages[1].content), {
                最近助手消息: ['The archive opens', 'There is a map inside'],
                最新用户消息: 'I take the map',
                候选条目: [
                    { 编号: 1, 世界书: 'City', 条目: 'Archive', 启用条件: 'The archive is open.' },
                    { 编号: 2, 世界书: 'City', 条目: 'Map', 启用条件: 'The map has been found.' },
                ],
            });
            return '```json\n{"启用":[2,1,2]}\n```';
        },
    });

    assert.deepEqual(result, [2, 1]);
});

test('accepts an empty decision and omits assistant context when configured to zero', async () => {
    const result = await requestRouteSelection({
        candidates: promptCandidates,
        settings: { historyCount: 0 },
        messages: [{ role: 'assistant', content: 'Previous scene' }],
        request: async ({ messages }) => {
            assert.deepEqual(JSON.parse(messages[1].content).最近助手消息, []);
            return '{"enabled":[]}';
        },
    });

    assert.deepEqual(result, []);
    assert.deepEqual(await requestRouteSelection({ candidates: [] }), []);
});

test('rejects malformed JSON and invalid candidate indices', async () => {
    for (const reply of [
        'enable everything',
        '[1]',
        '{}',
        '{"enabled":["1"]}',
        '{"enabled":[0]}',
        '{"enabled":[1.5]}',
        '{"enabled":[1,3]}',
        '{"enabled":[1],"启用":[2]}',
        { enabled: [1] },
    ]) {
        await assert.rejects(requestRouteSelection({ candidates: promptCandidates, request: async () => reply }));
    }
});
