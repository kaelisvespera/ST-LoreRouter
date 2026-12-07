import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseWorldbookJson } from '../engine/worldbook_adapter.js';
import { runSemanticWorldbookSearch } from '../engine/retrieval_engine.js';
import { fetchModelForHost } from '../engine/routing_config.js';

const root = 'https://maas-api.cn-huabei-1.xf-yun.com';
const { entries } = parseWorldbookJson([{ uid: 1, content: 'Harbor chimes', key: ['harbor bell'] }, { uid: 2, content: 'Mountain route', key: ['ridge'] }], { bookId: 'fixture' });
const config = { mode: 'embedding', embeddingBase: root + '/v2', embeddingKey: 'fixture-key', embeddingModel: 'published-model-id', bypassCache: true, enableLinkExpansion: false };
const options = { entries, chatMessages: [{ is_user: true, mes: 'saltwater sound' }], config };

function mockVectors(calls) {
    return async (url, init) => {
        const body = JSON.parse(init.body);
        calls.push({ url, headers: init.headers, ...body });
        return { ok: true, json: async () => ({ data: body.input.map((text, index) => ({
            index, embedding: text.includes('Mountain route') ? [0, 1] : [1, 0],
        })).reverse() }) };
    };
}

test('Xfyun v2 embeddings use published model, Bearer and indexed float vectors; semantic-only hit wins', async () => {
    const calls = [];
    const result = await runSemanticWorldbookSearch({ ...options, fetchImpl: mockVectors(calls) });
    assert.equal(result.modeUsed, 'embedding');
    assert.deepEqual(result.selected.map(hit => hit.id), ['fixture:1']);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, root + '/v2/embeddings');
    assert.equal(calls[0].model, 'published-model-id');
    assert.equal(calls[0].headers.Authorization, 'Bearer fixture-key');
    assert.equal(calls[0].input.length, 3);
});

test('TT uses its proxy and preserves a complete v1 embeddings endpoint', async (t) => {
    const tauri = globalThis.__TAURITAVERN__, fetch = globalThis.fetch;
    t.after(() => { globalThis.__TAURITAVERN__ = tauri; globalThis.fetch = fetch; });
    globalThis.__TAURITAVERN__ = {};
    const calls = [];
    globalThis.fetch = mockVectors(calls);
    const result = await runSemanticWorldbookSearch({ ...options, config: { ...config, embeddingBase: root + '/v1/embeddings/' }, fetchImpl: fetchModelForHost });
    assert.equal(result.modeUsed, 'embedding');
    assert.equal(calls[0].url, '/proxy/' + encodeURIComponent(root + '/v1/embeddings'));
});

test('auto mode and incomplete or wrong endpoint configurations never send a vector request', async () => {
    for (const patch of [{ mode: 'auto' }, { embeddingKey: '' }, { embeddingBase: root + '/v2/chat/completions' }]) {
        const calls = [];
        const result = await runSemanticWorldbookSearch({ ...options, config: { ...config, ...patch }, fetchImpl: mockVectors(calls) });
        assert.equal(result.modeUsed, 'local');
        assert.equal(calls.length, 0);
    }
});

test('malformed, rate-limited or timed-out requests fall back locally; an already cancelled generation sends nothing', async () => {
    for (const fixture of [
        async () => ({ ok: true, json: async () => ({ data: [{ index: 0, embedding: [0, 0] }] }) }),
        async () => ({ ok: false, status: 429 }),
        async (_url, init) => new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(init.signal.reason), { once: true })),
    ]) {
        const result = await runSemanticWorldbookSearch({ ...options,
            chatMessages: [{ is_user: true, mes: 'harbor bell' }],
            config: { ...config, embeddingModel: 'fallback-fixture', timeoutMs: 200 }, fetchImpl: fixture });
        assert.equal(result.modeUsed, 'local');
        assert.deepEqual(result.selected.map(hit => hit.id), ['fixture:1']);
        assert.match(result.reason, /Embedding/);
    }
    await assert.rejects(runSemanticWorldbookSearch({ ...options, signal: AbortSignal.abort(new Error('chat changed')),
        fetchImpl: () => assert.fail('a cancelled run must never contact the provider') }), /chat changed/);
});

test('batched document vectors are reused in memory; only the new query is requested', async () => {
    const calls = [];
    const books = Array.from({ length: 40 }, (_, i) => ({ id: 'row-' + i, title: 'Topic ' + i, content: 'Entry ' + i }));
    const cfg = { ...config, embeddingModel: 'batch-fixture' };
    const next = (mes) => runSemanticWorldbookSearch({ ...options, config: cfg, entries: books, chatMessages: [{ is_user: true, mes }], fetchImpl: mockVectors(calls) });
    await next('first query');
    assert.equal(calls.reduce((sum, call) => sum + call.input.length, 0), 41);
    assert.ok(calls.length > 1);
    assert.ok(calls.every(call => call.input.length <= 16));
    calls.length = 0;
    await next('another query');
    assert.equal(calls.length, 1);
    assert.equal(calls[0].input.length, 1);
});

test('SiliconFlow base URL and full embeddings endpoint work with OpenAI-compatible float vectors', async () => {
    for (const embeddingBase of ['https://api.siliconflow.cn/v1', 'https://api.siliconflow.cn/v1/embeddings/']) {
        const calls = [];
        const result = await runSemanticWorldbookSearch({ ...options, config: {
            ...config, embeddingBase, embeddingModel: 'BAAI/bge-m3',
        }, fetchImpl: mockVectors(calls) });
        assert.equal(result.modeUsed, 'embedding');
        assert.deepEqual(result.selected.map(hit => hit.id), ['fixture:1']);
        assert.equal(calls[0].url, 'https://api.siliconflow.cn/v1/embeddings');
        assert.equal(calls[0].model, 'BAAI/bge-m3');
        assert.equal(calls[0].encoding_format, 'float');
    }
});

test('vector + rerank sends only the best vector candidates and preserves keyword hits', async () => {
    const books = Array.from({ length: 55 }, (_, i) => ({
        id: 'row-' + i, title: 'Topic ' + i, content: 'Entry ' + String(i).padStart(2,'0') + '.',
        key: i === 54 ? ['harbor bell'] : [],
    }));
    const cfg = { ...config, mode: 'embedding_rerank', embeddingModel: 'funnel-fixture',
        rerankBase: 'https://reranker.example/v1', rerankModel: 'rerank-fixture' };
    const requests = [];
    const result = await runSemanticWorldbookSearch({ ...options, config: cfg, entries: books,
        chatMessages: [{ is_user: true, mes: 'harbor bell' }], fetchImpl: async (url, init) => {
            if (url.endsWith('/rerank')) {
                const { documents } = JSON.parse(init.body);
                requests.push(...documents);
                return { ok: true, json: async () => ({ results: documents.map((_, index) => ({ index, relevance_score: 0.95 })) }) };
            }
            return mockVectors([])(url, init);
        } });
    assert.equal(result.modeUsed, 'embedding_rerank');
    assert.ok(requests.length >= 40 && requests.length < books.length);
    assert.ok(result.selected.some(hit => hit.id === 'row-54'));
});

test('combined mode can fall back to vector ranking if rerank is unavailable', async () => {
    const configCombined = { ...config, mode: 'embedding_rerank', embeddingModel: 'fallback-combined',
        rerankBase: 'https://reranker.example/v1', rerankModel: 'rerank-fixture' };
    const result = await runSemanticWorldbookSearch({ ...options, config: configCombined, fetchImpl: (url, init) =>
        url.endsWith('/rerank') ? Promise.reject(new Error('simulated rerank outage')) : mockVectors([])(url, init) });
    assert.equal(result.modeUsed, 'embedding');
    assert.deepEqual(result.selected.map(hit => hit.id), ['fixture:1']);
});
