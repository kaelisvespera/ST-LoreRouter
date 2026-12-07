import assert from 'node:assert/strict';
import { test } from 'node:test';
import { requestRerankApi } from '../engine/retrieval_engine.js';

const host = 'https://maas-api.cn-huabei-1.xf-yun.com';
const cfg = { rerankFormat: 'xfyun', apiKey: 'synthetic-key', model: 'published-rerank-id' };

test('Xingchen sends only documented fields and preserves original indices', async () => {
    for (const [address, suffix] of [['', '/v2/rerank'], ['/v2/', '/v2/rerank'], ['/v1/rerank/', '/v1/rerank']]) {
        const result = await requestRerankApi('sound', ['harbor', 'wind'], { ...cfg, baseUrl: host + address }, {
            fetchImpl: async (url, init) => {
                assert.equal(url, host + suffix);
                assert.equal(init.headers.Authorization, 'Bearer synthetic-key');
                assert.deepEqual(JSON.parse(init.body), { model: cfg.model, query: 'sound', documents: ['harbor', 'wind'] });
                return { ok: true, json: async () => ({ results: [{ index: 1, relevance_score: 0.95 }, { index: 0, relevance_score: 0.2 }] }) };
            },
        });
        assert.deepEqual(result, [{ index: 1, relevanceScore: 0.95 }, { index: 0, relevanceScore: 0.2 }]);
    }
});

test('Xingchen rejects an embeddings URL, chat URL, or a different host without sending', async () => {
    for (const baseUrl of [host + '/v2/embeddings', host + '/v2/chat/completions', 'https://other.example/v2']) {
        await assert.rejects(requestRerankApi('query', ['doc'], { ...cfg, baseUrl }, {
            fetchImpl: () => assert.fail('unexpected provider request'),
        }), /星辰重排需要/);
    }
});

test('Xingchen refuses invalid mappings and does not expose provider error content', async () => {
    const opts = { ...cfg, baseUrl: host + '/v2' };
    await assert.rejects(requestRerankApi('query', ['doc'], opts, { fetchImpl: async () => ({ ok: false, status: 429 }) }), /星辰重排 HTTP 429/);
    await assert.rejects(requestRerankApi('query', ['doc'], opts, { fetchImpl: async () => ({
        ok: true, json: async () => ({ results: [{ index: 10, relevance_score: 0.9 }] }),
    }) }), /无效/);
});
