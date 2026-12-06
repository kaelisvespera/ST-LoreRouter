import { getRouteKey } from './rule_router.js';

export const DEFAULT_ROUTING = {
    enabled: false,
    endpoint: '',
    apiKey: '',
    model: '',
    prompt: '',
    historyCount: 4,
    timeoutMs: 30000,
    rules: [],
};

export function importRuleRouterConfig(data, current) {
    if (data?.__crr_export !== true || (data.filters == null && data.global == null)) {
        throw new Error('请选择从规则路由导出的 JSON 配置。');
    }

    const rules = new Map(current.rules.map(rule => [getRouteKey(rule.book, rule.name), rule]));
    let count = 0;
    for (const [book, entries] of Object.entries(data.filters ?? {})) {
        const names = new Map(Object.entries(entries ?? {}).map(([key, entry]) => [
            key,
            /^\d+$/.test(key) && typeof entry?.comment === 'string' && entry.comment.trim() ? entry.comment : key,
        ]));
        for (const [key, entry] of Object.entries(entries ?? {})) {
            if (entry?.enabled !== true || typeof entry.condition !== 'string' || !entry.condition.trim()) continue;
            const name = names.get(key);
            const linked = Array.isArray(entry.linked)
                ? entry.linked.filter(link => typeof link === 'string' || Number.isInteger(link))
                    .map(link => names.get(String(link)) ?? String(link))
                : [];
            rules.set(getRouteKey(book, name), { book, name, condition: entry.condition.trim(), linked });
            count++;
        }
    }

    const global = data.global ?? {};
    const settings = { ...current, rules: [...rules.values()] };
    if (typeof global.api?.url === 'string') settings.endpoint = global.api.url.trim();
    if (typeof global.api?.model === 'string') settings.model = global.api.model.trim();
    if (typeof global.prompt === 'string') settings.prompt = global.prompt;
    if (Number.isInteger(global.historyCount) && global.historyCount >= 0) settings.historyCount = global.historyCount;
    if (Number.isFinite(global.requestTimeoutSec) && global.requestTimeoutSec > 0) {
        settings.timeoutMs = global.requestTimeoutSec * 1000;
    }
    return { settings, count };
}

export function fetchModelForHost(url, init) {
    if (globalThis.__TAURITAVERN__ || globalThis.__TAURITAVERN_MAIN_READY__) {
        return fetch(`/proxy/${encodeURIComponent(String(url))}`, init);
    }
    return fetch(url, init);
}

export async function requestFlashCompletion({ messages, settings, signal }, fetchImpl = fetchModelForHost) {
    let url;
    try {
        url = new URL(settings.endpoint.trim());
        if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) throw new Error();
    } catch {
        throw new Error('路由 API 地址需要是有效的 HTTP(S) URL。');
    }

    const path = url.pathname.replace(/\/+$/, '');
    url.pathname = path.endsWith('/chat/completions') ? path : `${path}/chat/completions`;
    url.hash = '';
    const headers = { 'Content-Type': 'application/json' };
    if (settings.apiKey?.trim()) headers.Authorization = `Bearer ${settings.apiKey.trim()}`;
    const response = await fetchImpl(url.href, {
        method: 'POST',
        headers,
        body: JSON.stringify({ model: settings.model.trim(), messages, stream: false }),
        signal,
    });
    if (!response.ok) throw new Error(`路由 API 返回 HTTP ${response.status}。`);
    const body = await response.json();
    const content = body?.choices?.[0]?.message?.content;
    if (typeof content !== 'string') throw new Error('路由 API 响应缺少模型正文。');
    return content;
}
