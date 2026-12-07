import { getRouteKey } from './rule_router.js';

const LORE_SOURCES = ['globalLore', 'characterLore', 'chatLore', 'personaLore'];

export function applySemanticHitsToWorldInfo(payload, injectedEntries, route) {
    if (!injectedEntries?.length) return;

    const originals = new Map();
    for (const source of LORE_SOURCES) {
        if (!Array.isArray(payload?.[source])) continue;
        for (const original of payload[source]) {
            originals.set(getRouteKey(original.world, original.uid), original);
        }
    }

    for (const hit of injectedEntries) {
        const entry = hit.entry ?? hit;
        const world = entry._nativeWorld ?? entry.bookName;
        if (entry._bookSource !== 'st' || entry.disabled || !world || entry.uid == null || !entry.content) continue;

        const key = getRouteKey(world, entry.uid);
        if (route?.allowedKeys?.has(key) || route?.deniedKeys?.has(key)) continue;

        const original = originals.get(key);
        if (!original || original.disable == true || original.constant) continue;
        // The semantic pass already rolled probability. The host still owns placement and scan constraints.
        original.useProbability = false;
        original.constant = true;
    }
}
