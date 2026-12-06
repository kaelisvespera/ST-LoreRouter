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

const UID_KEY = /^\d+$/;

function readRuleRouterSettings(data, current, liveEntries, includeInactive = false) {
    const liveNames = new Map();
    for (const entry of liveEntries) {
        const book = entry?.world ?? entry?.book;
        const name = entry?.comment ?? entry?.name;
        if (typeof book === 'string' && entry.uid != null && typeof name === 'string' && name.trim()) {
            liveNames.set(getRouteKey(book, entry.uid), name);
        }
    }

    const rules = new Map((current.rules ?? []).map(rule => [getRouteKey(rule.book, rule.name), rule]));
    let count = 0;
    for (const [book, entries] of Object.entries(data.filters ?? {})) {
        const filters = Object.entries(entries ?? {});
        const names = new Map();
        for (const [key, entry] of filters) {
            if (!UID_KEY.test(key)) continue;
            const liveName = liveNames.get(getRouteKey(book, key));
            if (typeof entry?.comment === 'string' && entry.comment.trim()) names.set(key, entry.comment);
            else if (liveName) names.set(key, liveName);
        }
        for (const [key, entry] of filters) {
            const condition = typeof entry?.condition === 'string' ? entry.condition.trim() : '';
            if (!condition || (!includeInactive && entry?.enabled !== true)) continue;
            const name = names.get(key) ?? key;
            const linked = Array.isArray(entry.linked)
                ? entry.linked.filter(link => typeof link === 'string' || Number.isInteger(link))
                    .map(link => names.get(String(link))
                        ?? (UID_KEY.test(String(link)) ? liveNames.get(getRouteKey(book, link)) : undefined)
                        ?? String(link))
                : [];
            const rule = { book, name, condition, linked };
            if (entry.enabled !== true) rule.enabled = false;
            rules.set(getRouteKey(book, name), rule);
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

export function importRuleRouterConfig(data, current) {
    if (data?.__crr_export !== true || (data.filters == null && data.global == null)) {
        throw new Error('请选择从规则路由导出的 JSON 配置。');
    }
    return readRuleRouterSettings(data, current, []);
}

export function upgradeRoutingConfig(current = {}) {
    if (current.version === 2) return current;
    const hasLocalConfig = Object.entries(DEFAULT_ROUTING).some(([key, value]) => key === 'rules'
        ? current?.rules?.length > 0
        : current?.[key] !== undefined && current[key] !== value);

    if (current.source !== 'legacy' && (current.source === 'local' || hasLocalConfig)) {
        const values = Object.fromEntries(Object.keys(DEFAULT_ROUTING)
            .filter(key => current[key] !== undefined).map(key => [key, current[key]]));
        return { ...DEFAULT_ROUTING, ...values, version: 2 };
    }
    return typeof current.legacyEnabled === 'boolean'
        ? { version: 2, enabled: current.legacyEnabled }
        : { version: 2 };
}

function sameOrigin(left, right) {
    try {
        return new URL(left).origin === new URL(right).origin;
    } catch {
        return false;
    }
}

export function resolveRoutingConfig(current, legacy, liveEntries = [], { includeLegacyKey = false } = {}) {
    const local = upgradeRoutingConfig(current);
    const inherited = readRuleRouterSettings({ global: legacy, filters: legacy?.filters }, DEFAULT_ROUTING, liveEntries, true).settings;
    const hasLegacyConfig = Boolean(inherited.rules.length || inherited.endpoint || inherited.model);
    const values = Object.fromEntries(Object.keys(DEFAULT_ROUTING)
        .filter(key => local[key] !== undefined).map(key => [key, local[key]]));
    const settings = { ...inherited, enabled: hasLegacyConfig && legacy?.enabled !== false, ...values };

    if (local.ruleEdits?.length) {
        const rules = new Map(settings.rules.map(rule => [getRouteKey(rule.book, rule.name), rule]));
        for (const edit of local.ruleEdits) {
            const key = getRouteKey(edit.book, edit.name);
            if (edit.removed) rules.delete(key);
            else rules.set(key, edit);
        }
        settings.rules = [...rules.values()];
    }

    const inheritedKey = sameOrigin(settings.endpoint, inherited.endpoint) ? legacy?.api?.key : '';
    const apiKey = typeof local.apiKey === 'string' ? local.apiKey : String(inheritedKey ?? '');
    settings.hasApiKey = Boolean(apiKey.trim());
    settings.apiKey = includeLegacyKey ? apiKey : '';
    return { settings };
}

export function saveRoutingRuleEdit(current, { book, name, condition, enabled, linked }, removed = false) {
    const key = getRouteKey(book, name);
    const edit = removed ? { book, name, removed: true } : { book, name, condition, enabled, linked: [...(linked || [])] };
    current.ruleEdits = [...(current.ruleEdits || []).filter(rule => getRouteKey(rule.book, rule.name) !== key), edit];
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
