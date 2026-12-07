import { createTimeoutAbort, sanitizeSurrogates } from './query_builder.js';

const BATCH_SIZE = 16;
const CACHE_SIZE = 512;
const MAX_DIMENSIONS = 8192;
let providerCache;

function resolveEndpoint(base) {
    let url;
    try { url = new URL(String(base ?? '').trim()); } catch { return null; }
    if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) return null;
    let path = url.pathname.replace(/\/+$/, '');
    if (/\/(?:chat\/completions|rerank|decisions|systemone)$/i.test(path)) return null;
    if (!path && url.hostname === 'maas-api.cn-huabei-1.xf-yun.com') path = '/v2';
    if (!path && url.hostname === 'api.siliconflow.cn') path = '/v1';
    url.pathname = /\/embeddings$/i.test(path) ? path : path + '/embeddings';
    return url.href;
}

function normalizedVectors(data, size) {
    if (!Array.isArray(data) || data.length !== size) throw new Error('Embedding 返回的向量数量不对');
    const vectors = new Array(size);
    for (const row of data) {
        const v = row?.embedding, i = row?.index;
        if (!Number.isInteger(i) || i < 0 || i >= size || vectors[i]
            || !Array.isArray(v) || !v.length || v.length > MAX_DIMENSIONS || !v.every(Number.isFinite)) {
            throw new Error('Embedding 返回了无效的向量或索引');
        }
        const norm = Math.hypot(...v);
        if (!norm || !Number.isFinite(norm)) throw new Error('Embedding 返回了无法比较的向量');
        vectors[i] = Float32Array.from(v, value => value / norm);
    }
    return vectors;
}

export async function scoreWithEmbeddings(query, documents, config, { fetchImpl, signal, timeoutMs }) {
    signal?.throwIfAborted();
    const endpoint = resolveEndpoint(config.embeddingBase);
    const model = String(config.embeddingModel ?? '').trim();
    const key = String(config.embeddingKey ?? '').trim();
    if (!endpoint || !model || !key) throw new Error('请填写 Embedding HTTPS 地址、服务模型 ID 和 API Key');

    if (providerCache?.endpoint !== endpoint || providerCache.model !== model || providerCache.key !== key) {
        providerCache = { endpoint, model, key, vectors: new Map() };
    }
    const cache = providerCache.vectors;
    const text = sanitizeSurrogates(String(query).slice(0, 2000));
    const docs = documents.map(value => sanitizeSurrogates(String(value).slice(0, 2000)));
    const known = new Map();
    for (const doc of new Set(docs)) {
        const value = cache.get(doc);
        if (value) {
            cache.delete(doc);
            cache.set(doc, value);
            known.set(doc, value);
        }
    }
    const missing = [...new Set([text, ...docs.filter(doc => !known.has(doc))])];
    const timed = createTimeoutAbort(signal, timeoutMs);
    try {
        let dimensions;
        for (let offset = 0; offset < missing.length; offset += BATCH_SIZE) {
            timed.signal.throwIfAborted();
            const input = missing.slice(offset, offset + BATCH_SIZE);
            const response = await fetchImpl(endpoint, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key },
                body: JSON.stringify({ model, input, encoding_format: 'float' }),
                signal: timed.signal,
            });
            if (!response.ok) throw new Error('Embedding HTTP ' + response.status);
            const vectors = normalizedVectors((await response.json())?.data, input.length);
            timed.signal.throwIfAborted();
            dimensions ??= vectors[0].length;
            if (vectors.some(v => v.length !== dimensions)) throw new Error('Embedding 返回的向量维度不一致');
            input.forEach((item, i) => {
                known.set(item, vectors[i]);
                if (item !== text) {
                    cache.set(item, vectors[i]);
                    if (cache.size > CACHE_SIZE) cache.delete(cache.keys().next().value);
                }
            });
        }
        const q = known.get(text);
        if (docs.some(doc => known.get(doc)?.length !== q.length)) {
            cache.clear();
            throw new Error('Embedding 模型维度已变化，下轮将重新建立缓存');
        }
        return docs.map(doc => {
            const vector = known.get(doc);
            let score = 0;
            for (let i = 0; i < q.length; i++) score += q[i] * vector[i];
            return Math.max(0, Math.min(1, score));
        });
    } finally {
        timed.cleanup();
    }
}
