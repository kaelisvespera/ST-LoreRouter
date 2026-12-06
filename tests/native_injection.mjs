import assert from 'node:assert/strict';
import { test } from 'node:test';
import { applySemanticHitsToWorldInfo } from '../engine/native_injection.js';
import { getRouteKey } from '../engine/rule_router.js';
import { parseWorldbookJson } from '../engine/worldbook_adapter.js';

function semanticHits(bookName, entries) {
    const book = parseWorldbookJson({ entries }, { bookId: `st:${bookName}`, bookName });
    return book.entries.map((entry) => ({ entry: { ...entry, _bookSource: 'st', _nativeWorld: bookName } }));
}

test('semantic winners use the existing native entries and retain position, depth, role, and outlet', () => {
    const entries = Array.from({ length: 8 }, (_, position) => ({
        uid: position,
        content: `content ${position}`,
        comment: `title ${position}`,
        world: 'Town',
        position,
        depth: 7,
        role: 2,
        outletName: 'evening_news',
        order: 101 + position,
        probability: 30,
        useProbability: true,
        group: 'setting',
        cooldown: 2,
        ignoreBudget: false,
    }));
    const original = structuredClone(entries);
    const payload = {
        globalLore: entries.slice(0, 2),
        characterLore: entries.slice(2, 4),
        chatLore: entries.slice(4, 6),
        personaLore: entries.slice(6),
    };

    applySemanticHitsToWorldInfo(payload, semanticHits('Town', original));

    assert.deepEqual(Object.values(payload).map((list) => list.length), [2, 2, 2, 2]);
    assert.deepEqual(entries, original.map((entry) => ({ ...entry, useProbability: false, constant: true })));
});

test('only winners from inactive native books join the scan and their raw data stays untouched', () => {
    const entries = [
        { uid: 4, content: 'selected', position: 7, outletName: 'bulletin', characterFilter: { names: ['Lee'] } },
        { uid: 5, content: 'not picked', position: 1 },
    ];
    const [hit] = semanticHits('Inactive', entries);
    const existing = { uid: 4, world: 'Active', constant: false, content: 'other book, same UID' };
    const payload = { globalLore: [existing] };

    applySemanticHitsToWorldInfo(payload, [hit]);
    applySemanticHitsToWorldInfo(payload, [hit]);

    assert.equal(payload.globalLore.length, 2);
    assert.equal(existing.constant, false);
    const synthetic = payload.globalLore[1];
    assert.deepEqual(synthetic, {
        ...entries[0], world: 'Inactive', order: 100, depth: 3, constant: true, useProbability: false,
    });
    synthetic.characterFilter.names.push('Changed');
    assert.deepEqual(hit.entry.stPassthrough.characterFilter.names, ['Lee']);
});

test('semantic hits respect routed entries and native disabled entries', () => {
    const entries = [
        { uid: 1, content: 'allowed' },
        { uid: 2, content: 'denied' },
        { uid: 3, content: 'native disabled' },
        { uid: 4, content: 'denied outside the active book list' },
    ];
    const globalLore = entries.slice(0, 3).map((entry) => ({ ...entry, world: 'Town', disable: entry.uid === 3 }));
    const route = {
        allowedKeys: new Set([getRouteKey('Town', 1)]),
        deniedKeys: new Set([getRouteKey('Town', 2), getRouteKey('Town', 4)]),
    };
    const baseline = structuredClone(globalLore);

    applySemanticHitsToWorldInfo({ globalLore }, semanticHits('Town', entries), route);

    assert.deepEqual(globalLore, baseline);
});
