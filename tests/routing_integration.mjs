import assert from 'node:assert/strict';
import { cp, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { test } from 'node:test';
import { importRuleRouterConfig } from '../engine/routing_config.js';
import { clearSwipeCache, runSemanticWorldbookSearch } from '../engine/retrieval_engine.js';
import { parseWorldbookJson } from '../engine/worldbook_adapter.js';

test('manifest interceptor routes green entries and stages semantic hits at native positions', async (t) => {
    const temp = await realpath(tmpdir());
    const fixture = await mkdtemp(join(temp, 'lorerouter-test-'));
    t.after(async () => {
        const path = await realpath(fixture);
        assert.equal(dirname(path), temp);
        await rm(path, { recursive: true, force: true });
    });

    const extension = join(fixture, 'scripts', 'extensions', 'third-party', 'ST-LoreRouter');
    await mkdir(extension, { recursive: true });
    for (const item of ['index.js', 'engine', 'ui']) await cp(new URL(`../${item}`, import.meta.url), join(extension, item), { recursive: true });

    await writeFile(join(fixture, 'package.json'), '{"type":"module"}');
    await writeFile(join(fixture, 'script.js'), `
        const listeners = new Map();
        export const event_types = Object.fromEntries(['WORLDINFO_ENTRIES_LOADED','GENERATION_ENDED','GENERATION_STOPPED','CHAT_CHANGED'].map(e => [e,e]));
        export const eventSource = {
            on(name, listener) { listeners.set(name, [...(listeners.get(name) || []), listener]); },
            async emit(name, value) { for (const listener of listeners.get(name) || []) await listener(value); },
        };
        export const prompts = new Map();
        export function setExtensionPrompt(key, text) { prompts.set(key, text); }
        export let savedSettings = 0;
        export function saveSettingsDebounced() { savedSettings++; }
    `);
    await writeFile(join(fixture, 'scripts', 'extensions.js'), `
        export const extension_settings = { st_lore_router: {
            enabled: true, mode: 'local', booksInitialized: true, enabledBookIds: ['st:Town', 'st:Harbor'],
            decisionKeys: ['***'], decisionApiKey: 'older-alias-key',
            decisionKey: ' , *** , first-decision-key;second-decision-key\\nthird-decision-key', routing: {
                enabled: true, endpoint: 'https://model.example/v1', model: 'flash', apiKey: 'fixture', timeoutMs: 1000,
                rules: [
                    { book: 'Town', name: 'Archive', condition: 'Player seeks old records', linked: ['Map'] },
                    { book: 'Town', name: 'Party', condition: 'Player wants to party', linked: [] },
                ],
            },
        } };
        export const ctx = { chatId: 'main', chat: [{ is_user: true, mes: 'Find old records near the party lantern and dock.' }], chatMetadata: {} };
        export const getContext = () => ctx;
    `);
    await writeFile(join(fixture, 'scripts', 'world-info.js'), `
        import { eventSource, event_types } from '../script.js';
        import { ctx } from './extensions.js';
        export const world_names = ['Town', 'Harbor'];
        export const selected_world_info = ['Town'];
        export const book = { entries: {
            1: { uid: 1, comment: 'Archive', key: ['archive keyword'], content: 'ARCHIVE_NATIVE', constant: false, useProbability: true, probability: 0, position: 4, depth: 3 },
            2: { uid: 2, comment: 'Map', key: ['map keyword'], content: 'MAP_NATIVE', constant: false },
            3: { uid: 3, comment: 'Party', key: ['party'], content: 'PARTY_DENIED', constant: false },
            4: { uid: 4, comment: 'Lantern', key: ['lantern'], content: 'LANTERN_SEMANTIC', constant: false, position: 4, depth: 6, role: 1 },
        } };
        const harbor = { entries: {
            4: { uid: 4, comment: 'Dock', key: ['dock'], content: 'DOCK_SEMANTIC', constant: false, position: 7, outletName: 'harbor', order: 71 },
            5: { uid: 5, comment: 'Safflower', key: ['safflower'], content: 'OUT_OF_CONTEXT', constant: false },
        } };
        export const loadWorldInfo = async () => { throw Error('Semantic retrieval must use only native scan entries'); };
        export async function getSortedEntries() {
            const globalLore = Object.values(book.entries).map(entry => ({ ...entry, world: 'Town' }));
            const chatLore = ctx.chatMetadata.world_info === 'Harbor'
                ? Object.values(harbor.entries).map(entry => ({ ...entry, world: 'Harbor' })) : [];
            await eventSource.emit(event_types.WORLDINFO_ENTRIES_LOADED, { globalLore, chatLore });
            return structuredClone([...globalLore, ...chatLore]);
        }
        export async function scan(text) {
            return (await getSortedEntries()).filter(e => !e.disable &&
                (e.constant || e.key.some(key => text.includes(key))) && (!e.useProbability || e.probability > 0));
        }
    `);

    const originalFetch = globalThis.fetch;
    const originalTauri = globalThis.__TAURITAVERN__;
    const originalInterceptor = globalThis.loreRouterGenerateInterceptor;
    t.after(() => {
        globalThis.fetch = originalFetch;
        globalThis.__TAURITAVERN__ = originalTauri;
        globalThis.loreRouterGenerateInterceptor = originalInterceptor;
    });
    globalThis.__TAURITAVERN__ = {};
    let reply = '{"启用":[1]}';
    let calls = 0;
    let requestStarted;
    let stoppedSignal;
    let expectedKey = 'fixture';
    let expectedModel = 'flash';
    globalThis.fetch = async (url, init) => {
        calls++;
        assert.equal(url, `/proxy/${encodeURIComponent('https://model.example/v1/chat/completions')}`);
        assert.equal(init.headers.Authorization, `Bearer ${expectedKey}`);
        assert.equal(JSON.parse(init.body).model, expectedModel);
        if (reply === null) {
            stoppedSignal = init.signal;
            requestStarted();
            return new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(init.signal.reason), { once: true }));
        }
        return { ok: true, json: async () => ({ choices: [{ message: { content: reply } }] }) };
    };

    const manifest = JSON.parse(await readFile(new URL('../manifest.json', import.meta.url), 'utf8'));
    await import(pathToFileURL(join(extension, manifest.js)));
    const interceptor = globalThis[manifest.generate_interceptor];
    const { ctx, extension_settings } = await import(pathToFileURL(join(fixture, 'scripts', 'extensions.js')));
    const script = await import(pathToFileURL(join(fixture, 'script.js')));
    const { prompts, eventSource, event_types } = script;
    const { scan, book } = await import(pathToFileURL(join(fixture, 'scripts', 'world-info.js')));
    const nativeText = ctx.chat[0].mes;

    await interceptor(ctx.chat, 4096, () => {}, 'normal');
    assert.equal(calls, 1);
    assert.equal(extension_settings.st_lore_router.decisionKey, 'first-decision-key');
    assert.equal(Object.hasOwn(extension_settings.st_lore_router, 'decisionKeys'), false);
    assert.equal(Object.hasOwn(extension_settings.st_lore_router, 'decisionApiKey'), false);
    assert.equal(script.savedSettings, 1);
    const native = await scan('');
    assert.deepEqual(native.map(entry => entry.comment), ['Archive', 'Map', 'Lantern']);
    assert.equal(native[0].depth, 3);
    assert.deepEqual([native[2].position, native[2].depth, native[2].role], [4, 6, 1]);
    assert.equal(book.entries[1].constant, false);
    assert.equal(book.entries[1].useProbability, true);
    assert.equal(book.entries[3].disable, undefined);
    assert.deepEqual(JSON.parse(ctx.chatMetadata.variables['路由激活规则']), ['Archive', 'Map']);
    assert.equal(prompts.size, 0, 'Native scan owns the full injection');

    await eventSource.emit(event_types.GENERATION_ENDED);
    assert.deepEqual((await scan(nativeText)).map(entry => entry.comment), ['Party', 'Lantern']);

    reply = '{"unexpected":true}';
    await interceptor(ctx.chat, 4096, () => {}, 'normal');
    assert.equal(script.savedSettings, 1);
    assert.deepEqual((await scan('')).map(entry => entry.comment), ['Party', 'Lantern']);
    assert.deepEqual(JSON.parse(ctx.chatMetadata.variables['路由激活规则']), []);
    assert.equal(prompts.size, 0);

    await eventSource.emit(event_types.CHAT_CHANGED);
    await interceptor(ctx.chat, 4096, () => {}, 'quiet');
    assert.equal(calls, 2);
    assert.equal([...prompts.values()].join(), '');

    reply = null;
    let hostAborted = false;
    const started = new Promise(resolve => { requestStarted = resolve; });
    const running = interceptor(ctx.chat, 4096, value => { hostAborted = value; }, 'swipe');
    await started;
    await interceptor(ctx.chat, 4096, () => {}, 'quiet');
    await eventSource.emit(event_types.GENERATION_ENDED);
    assert.equal(stoppedSignal.aborted, false);
    await eventSource.emit(event_types.GENERATION_STOPPED);
    await running;
    assert.equal(stoppedSignal.aborted, true);
    assert.equal(hostAborted, true);
    assert.deepEqual((await scan(nativeText)).map(entry => entry.comment), ['Party', 'Lantern']);

    reply = '{"启用":[1]}';
    expectedKey = 'legacy-fixture';
    expectedModel = 'legacy-flash';
    extension_settings.st_lore_router.routing = {};
    extension_settings.cultivation_rule_router = Object.freeze({
        enabled: true,
        api: Object.freeze({ url: 'https://model.example/v1/chat/completions/', key: expectedKey, model: expectedModel }),
        filters: { Town: { 1: { enabled: true, condition: 'Find records', linked: [2] } } },
    });
    await interceptor(ctx.chat, 4096, () => {}, 'normal');
    assert.equal(calls, 4);
    assert.deepEqual((await scan('')).map(entry => entry.comment), ['Archive', 'Map', 'Party', 'Lantern']);
    assert.deepEqual(JSON.parse(ctx.chatMetadata.variables['路由激活规则']), ['Archive', 'Map']);
    assert.deepEqual(extension_settings.st_lore_router.routing, { version: 2 });

    Object.assign(extension_settings.st_lore_router, { decisionKeys: [], decisionKey: '***', decisionApiKey: 'alias-key' });
    await interceptor(ctx.chat, 4096, () => {}, 'quiet');
    assert.equal(extension_settings.st_lore_router.decisionKey, 'alias-key');
    assert.equal(Object.hasOwn(extension_settings.st_lore_router, 'decisionKeys'), false);
    assert.equal(Object.hasOwn(extension_settings.st_lore_router, 'decisionApiKey'), false);
    assert.equal(script.savedSettings, 2);

    extension_settings.cultivation_rule_router = {};
    Object.assign(extension_settings.st_lore_router, {
        mode: 'rerank', rerankFormat: 'xfyun', rerankBase: 'https://maas-api.cn-huabei-1.xf-yun.com/v2',
        rerankKey: 'fixture', rerankModel: 'fake-reranker',
    });
    const outbound = [];
    globalThis.fetch = async (url, init) => {
        assert.equal(url, '/proxy/' + encodeURIComponent('https://maas-api.cn-huabei-1.xf-yun.com/v2/rerank'));
        assert.equal(init.headers.Authorization, 'Bearer fixture');
        const body = JSON.parse(init.body);
        assert.deepEqual(Object.keys(body), ['model', 'query', 'documents']);
        outbound.push(body);
        return { ok: true, json: async () => ({ results: body.documents.map((_, index) => ({ index, relevance_score: 0.91 })).reverse() }) };
    };
    await eventSource.emit(event_types.CHAT_CHANGED);
    await interceptor(ctx.chat, 4096, () => {}, 'normal');
    assert.ok(outbound.length > 0);
    assert.match(JSON.stringify(outbound), /LANTERN_SEMANTIC/);
    assert.ok((await scan('')).some(entry => entry.comment === 'Lantern'));
    assert.doesNotMatch(JSON.stringify(outbound), /DOCK_SEMANTIC|OUT_OF_CONTEXT/);
    await eventSource.emit(event_types.CHAT_CHANGED);
    ctx.chatId = 'vector';
    Object.assign(extension_settings.st_lore_router, { mode: 'embedding', embeddingBase: 'https://api.siliconflow.cn/v1',
        embeddingKey: 'fake-silicon-key', embeddingModel: 'mock-embedding' });
    const vectorRequests = [];
    globalThis.fetch = async (url, init) => {
        assert.equal(url, '/proxy/' + encodeURIComponent('https://api.siliconflow.cn/v1/embeddings'));
        const body = JSON.parse(init.body);
        vectorRequests.push(body);
        return { ok: true, json: async () => ({ data: body.input.map((_, index) => ({ index, embedding: [1, 0] })) }) };
    };
    await interceptor(ctx.chat, 4096, () => {}, 'normal');
    assert.ok(vectorRequests.length > 0);
    assert.match(JSON.stringify(vectorRequests), /LANTERN_SEMANTIC/);
    assert.doesNotMatch(JSON.stringify(vectorRequests), /DOCK_SEMANTIC|OUT_OF_CONTEXT/);
    await eventSource.emit(event_types.CHAT_CHANGED);
    ctx.chatId = 'harbor';
    ctx.chatMetadata = { world_info: 'Harbor' };
    extension_settings.st_lore_router.mode = 'local';
    await interceptor(ctx.chat, 4096, () => {}, 'normal');
    const dock = (await scan('')).find(entry => entry.comment === 'Dock');
    assert.deepEqual([dock.position, dock.outletName, dock.order], [7, 'harbor', 71]);
    delete ctx.chatMetadata.world_info;
    assert.ok(!(await scan('')).some(entry => entry.comment === 'Dock'), 'the final native scan must still own membership');
});

test('a different semantic pool cannot reuse hits from a pool with the same size', async () => {
    clearSwipeCache();
    const { entries } = parseWorldbookJson({ entries: [
        { uid: 1, key: ['observatory'], content: 'Old content' },
        { uid: 2, key: ['observatory'], content: 'New content' },
    ] }, { bookId: 'fixture' });
    const opts = { chatMessages: [{ is_user: true, mes: 'observatory' }], config: { mode: 'local' } };
    await runSemanticWorldbookSearch({ ...opts, entries: [entries[0]] });
    const result = await runSemanticWorldbookSearch({ ...opts, entries: [entries[1]] });
    assert.equal(result.reused, false);
    assert.deepEqual(result.selected.map(entry => entry.id), ['fixture:2']);
});

test('legacy rule import resolves old UID names and keeps the local API key', () => {
    const result = importRuleRouterConfig({
        __crr_export: true,
        global: { api: { url: 'https://model.example/v1', model: 'flash', key: 'ignored' }, historyCount: 0 },
        filters: { Town: {
            1: { enabled: true, condition: 'Read', comment: 'Archive', linked: [2] },
            2: { enabled: false, comment: 'Map' },
        } },
    }, { rules: [], apiKey: 'preserved' });
    assert.equal(result.count, 1);
    assert.equal(result.settings.apiKey, 'preserved');
    assert.equal(result.settings.historyCount, 0);
    assert.deepEqual(result.settings.rules, [{ book: 'Town', name: 'Archive', condition: 'Read', linked: ['Map'] }]);
});

test('edits to the same worldbook entry invalidate a swipe hit, but unchanged rows still reuse it', async () => {
    clearSwipeCache();
    const entry = (content, key) => parseWorldbookJson([{ uid: 7, comment: 'Workshop', content, key }], { bookId: 'scope' }).entries;
    const opts = { chatMessages: [{ is_user: true, mes: 'harbor bell' }], config: { mode: 'local' }, context: { chatId: 'revision-check' } };
    const first = await runSemanticWorldbookSearch({ ...opts, entries: entry('Old chart', ['harbor bell']) });
    assert.equal(first.selected[0].entry.content, 'Old chart');
    const cached = await runSemanticWorldbookSearch({ ...opts, entries: entry('Old chart', ['harbor bell']) });
    assert.equal(cached.reused, true);
    const updated = await runSemanticWorldbookSearch({ ...opts, entries: entry('New chart', ['harbor bell']) });
    assert.equal(updated.reused, false);
    assert.equal(updated.selected[0].entry.content, 'New chart');
    const changedKeys = await runSemanticWorldbookSearch({ ...opts, entries: entry('New chart', ['other place']) });
    assert.equal(changedKeys.reused, false);
    assert.deepEqual(changedKeys.selected, []);
});

test('many rerank batches limit concurrency without dropping any candidates', async () => {
    const entries = Array.from({length: 24}, (_, i) => ({id: 'burst-' + i, title: 'Fixture ' + i, content: 'Text ' + i}));
    let active = 0, peak = 0, total = 0;
    const result = await runSemanticWorldbookSearch({ entries, chatMessages: [{ is_user: true, mes: 'find that object' }],
        config: { mode: 'rerank', rerankBase: 'https://mock.local/v1', rerankModel: 'mock', rerankChunkSize: 2, bypassCache: true },
        fetchImpl: async (_url, init) => {
            active++; peak = Math.max(active, peak);
            await new Promise(resolve => setTimeout(resolve, 4));
            active--;
            const {documents} = JSON.parse(init.body);
            total += documents.length;
            return { ok: true, json: async () => ({results: documents.map((_, index) => ({index, relevance_score: 0.9}))}) };
        },
    });
    assert.equal(total, entries.length);
    assert.equal(result.trace.rerankScored, entries.length);
    assert.equal(peak, 3);
});

test('rerank deadline stops queued batches and falls back locally', async () => {
    const entries = Array.from({length: 20}, (_, i) => ({id: 'timeout-' + i, title: 'Filler ' + i, content: 'Document ' + i,
        keys: i === 0 ? ['workshop bell'] : []}));
    let started = 0, aborted = 0;
    const result = await runSemanticWorldbookSearch({ entries, chatMessages: [{ is_user: true, mes: 'workshop bell' }],
        config: { mode: 'rerank', rerankBase: 'https://mock.local/v1', rerankModel: 'mock', rerankChunkSize: 2, timeoutMs: 200 },
        fetchImpl: async (_url, init) => {
            started++;
            return new Promise((_, reject) => init.signal.addEventListener('abort', () => {
                aborted++;
                reject(init.signal.reason);
            }, { once: true }));
        },
    });
    assert.equal(started, 3);
    assert.equal(aborted, 3);
    assert.equal(result.modeUsed, 'local');
    assert.ok(result.selected.some(hit => hit.id === 'timeout-0'));
});
