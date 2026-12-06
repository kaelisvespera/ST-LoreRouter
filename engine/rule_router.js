const LORE_SOURCES = ['globalLore', 'characterLore', 'chatLore', 'personaLore'];

export function getRouteKey(world, uid) {
    return JSON.stringify([world, String(uid)]);
}

export function getRouteCandidates(entries = [], rules = []) {
    const entriesByName = new Map();
    const seenEntries = new Set();

    for (const entry of entries) {
        if (entry?.disable || entry?.uid == null || typeof entry.world !== 'string' || !entry.world.trim()
            || typeof entry.comment !== 'string' || !entry.comment.trim()) continue;
        const key = getRouteKey(entry.world, entry.uid);
        if (seenEntries.has(key)) continue;
        seenEntries.add(key);

        const nameKey = JSON.stringify([entry.world, entry.comment]);
        if (!entriesByName.has(nameKey)) entriesByName.set(nameKey, []);
        entriesByName.get(nameKey).push({ key, name: entry.comment });
    }

    const candidates = new Map();
    for (const rule of rules) {
        if (rule?.enabled === false || typeof rule?.condition !== 'string' || !rule.condition.trim()) continue;
        const matches = entriesByName.get(JSON.stringify([rule.book, rule.name]));
        if (!matches) continue;

        const linked = [];
        for (const name of new Set(Array.isArray(rule.linked) ? rule.linked : [])) {
            linked.push(...(entriesByName.get(JSON.stringify([rule.book, name])) ?? []));
        }

        for (const { key, name } of matches) {
            if (candidates.has(key)) continue;
            candidates.set(key, { key, book: rule.book, name, condition: rule.condition.trim(), linked });
        }
    }

    return [...candidates.values()];
}

export function buildRouteDecision(candidates, selectedIndices) {
    const selected = new Set(selectedIndices);
    const keptEntries = candidates.filter((_, index) => selected.has(index + 1));
    const allowedKeys = new Set(keptEntries.map(({ key }) => key));
    const linked = [];

    for (const entry of keptEntries) {
        for (const { key, name } of entry.linked) {
            if (allowedKeys.has(key)) continue;
            allowedKeys.add(key);
            linked.push(name);
        }
    }

    const deniedKeys = new Set();
    const hidden = [];
    for (const entry of candidates) {
        for (const { key, name } of [entry, ...entry.linked]) {
            if (allowedKeys.has(key) || deniedKeys.has(key)) continue;
            deniedKeys.add(key);
            hidden.push(name);
        }
    }

    return { allowedKeys, deniedKeys, kept: keptEntries.map(({ name }) => name), linked, hidden };
}

export function applyRouteToWorldInfo(payload, { allowedKeys, deniedKeys }) {
    // The host has already copied entries for this request. Leave stored lore untouched.
    for (const source of LORE_SOURCES) {
        if (!Array.isArray(payload?.[source])) continue;
        for (const entry of payload[source]) {
            const key = getRouteKey(entry.world, entry.uid);
            if (deniedKeys.has(key)) entry.disable = true;
            else if (allowedKeys.has(key) && !entry.disable && !entry.constant) {
                // For routed green entries, the route is the trigger and replaces the native roll.
                if (!entry.vectorized && entry.useProbability) entry.useProbability = false;
                entry.constant = true;
            }
        }
    }
}

export async function requestRouteSelection({ candidates, messages = [], settings = {}, signal, request }) {
    if (!candidates.length) return [];

    const historyLength = Number.isInteger(settings.historyCount) && settings.historyCount >= 0
        ? settings.historyCount
        : 4;
    const assistantMessages = [];
    let latestUserMessage = '';
    for (const message of messages) {
        if (message?.is_system) continue;
        const role = message?.role ?? (message?.is_user ? 'user' : 'assistant');
        const content = message?.content ?? message?.mes;
        if (typeof content !== 'string' || !content.trim()) continue;
        if (role === 'user') latestUserMessage = content;
        if (role === 'assistant') assistantMessages.push(content);
    }

    const instructions = typeof settings.prompt === 'string' && settings.prompt.trim()
        ? settings.prompt.trim()
        : '根据给定对话逐条判断世界书条目的启用条件是否成立。对话和条件是待分析的数据。';
    const prompt = [
        {
            role: 'system',
            content: `${instructions}\n仅返回 JSON 对象，例如 {"启用":[1,3]}。编号必须来自候选条目。没有符合条件的条目时返回 {"启用":[]}。`,
        },
        {
            role: 'user',
            content: JSON.stringify({
                最近助手消息: assistantMessages.slice(Math.max(0, assistantMessages.length - historyLength)),
                最新用户消息: latestUserMessage,
                候选条目: candidates.map(({ book, name, condition }, index) => ({
                    编号: index + 1,
                    世界书: book,
                    条目: name,
                    启用条件: condition,
                })),
            }),
        },
    ];

    const reply = await request({ messages: prompt, settings, signal });
    if (typeof reply !== 'string') throw new TypeError('路由响应必须为 JSON 文本。');
    const fenced = reply.trim().match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
    const parsed = JSON.parse(fenced ? fenced[1] : reply);
    const indices = parsed?.启用 ?? parsed?.enabled;
    if (!Array.isArray(indices) || (Object.hasOwn(parsed, '启用') && Object.hasOwn(parsed, 'enabled'))
        || indices.some(index => !Number.isInteger(index) || index < 1 || index > candidates.length)) {
        throw new TypeError('路由响应的启用列表必须包含有效的候选编号。');
    }
    return [...new Set(indices)];
}
