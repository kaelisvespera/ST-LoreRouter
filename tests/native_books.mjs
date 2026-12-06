import assert from 'node:assert/strict';
import { test } from 'node:test';
import { listNativeWorldbooks } from '../engine/native_books.js';

test('discovers installed books and all native active sources without reading book contents', async () => {
    const worldInfoMod = {
        world_names: ['Other', 'Shared', 'Primary', 'Other'],
        selected_world_info: ['Shared'],
        world_info: { charLore: [{ name: 'Amber.v2', extraBooks: ['Auxiliary', 'Shared'] }] },
        loadWorldInfo: () => assert.fail('discovery must not read entries'),
        updateWorldInfoList: () => assert.fail('the native catalog is already populated'),
    };
    const ctx = {
        characterId: 0,
        characters: [{ avatar: 'Amber.v2.png', data: { extensions: { world: 'Primary' } } }],
        chatMetadata: { world_info: 'Chat book' },
        powerUserSettings: { persona_description_lorebook: 'Shared' },
    };
    assert.deepEqual(await listNativeWorldbooks(worldInfoMod, ctx), [
        { name: 'Auxiliary', active: true, sources: ['auxiliary'] },
        { name: 'Chat book', active: true, sources: ['chat'] },
        { name: 'Primary', active: true, sources: ['character'] },
        { name: 'Shared', active: true, sources: ['global', 'auxiliary', 'persona'] },
        { name: 'Other', active: false, sources: [] },
    ]);
});

test('refreshes a cold TT catalog automatically and a warm catalog only when requested', async () => {
    let names = [];
    let refreshes = 0;
    const ctx = {
        getWorldInfoNames: () => names,
        async updateWorldInfoList() {
            refreshes += 1;
            names = refreshes === 1 ? ['First'] : ['Second'];
        },
    };
    const worldInfoMod = { selected_world_info: [], world_info: { globalSelect: ['Stale'] } };
    assert.deepEqual(await listNativeWorldbooks(worldInfoMod, ctx), [{ name: 'First', active: false, sources: [] }]);
    assert.equal((await listNativeWorldbooks(worldInfoMod, ctx))[0].name, 'First');
    assert.equal(refreshes, 1);
    assert.deepEqual(await listNativeWorldbooks(worldInfoMod, ctx, { refresh: true }), [
        { name: 'Second', active: false, sources: [] },
    ]);
    assert.equal(refreshes, 2);
});

test('keeps known books on a refresh exception and reports a cold failure', async () => {
    const error = new Error('network down');
    const ctx = { async updateWorldInfoList() { throw error; } };
    assert.deepEqual(await listNativeWorldbooks({ selected_world_info: ['Known'] }, ctx), [
        { name: 'Known', active: true, sources: ['global'] },
    ]);
    assert.deepEqual(await listNativeWorldbooks({ world_names: ['Installed'] }, ctx, { refresh: true }), [
        { name: 'Installed', active: false, sources: [] },
    ]);
    await assert.rejects(listNativeWorldbooks({}, ctx), error);
    assert.deepEqual(await listNativeWorldbooks({}, {}), []);
});
