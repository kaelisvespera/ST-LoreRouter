/**
 * LoreRouter - semantic worldbooks and rule routing for SillyTavern and TauriTavern.
 */

import { parseWorldbookJson } from './engine/worldbook_adapter.js';
import {
    requestPersistentStorage,
    idbListBooks,
    idbSaveBook,
    idbDeleteBook,
    idbGetChatRuntimeState,
    idbSaveChatRuntimeState,
    idbAppendRunLog,
    exportAllSnapshotJson,
    importSnapshotJson,
} from './engine/storage.js';
import { runSemanticWorldbookSearch, clearSwipeCache } from './engine/retrieval_engine.js';
import { packWorldbookEntries, formatPromptPayload } from './engine/injector.js';
import { getRouteKey, getRouteCandidates, buildRouteDecision, applyRouteToWorldInfo, requestRouteSelection } from './engine/rule_router.js';
import { DEFAULT_ROUTING, fetchModelForHost, importRuleRouterConfig, requestFlashCompletion, resolveRoutingConfig } from './engine/routing_config.js';
import { mountLoreSensePanel, mountStatusCapsule } from './ui/panel.js';
import { mountSettingsEntry, openSettingsEntry } from './ui/settings_entry.js';

const MODULE_NAME = 'st_lore_router';
const PROMPT_TAG = 'lorerouter_worldbook';

const DEFAULT_CONFIG = {
    enabled: true,
    mode: 'auto',
    llmIntentRewrite: false,
    maxTotalChars: 16000,
    depth: 3,
    timeoutMs: 2500,
    vibeFloor: 0.25,
    scanDepth: 2,
    rerankBase: '',
    rerankKey: '',
    rerankModel: 'BAAI/bge-reranker-v2-m3',
    decisionBase: '',
    decisionKey: '',
    decisionModel: 'gemini-decision-1',
    llmBase: '',
    llmKey: '',
    llmModel: '',
    maxTokens: '',
    temperature: '',
    reasoningEffort: '',
    retrievalLimits: {},
    booksInitialized: false,
    enabledBookIds: [],
};

const stRootUrl = new URL(
    import.meta.url.includes('/scripts/extensions/')
        ? import.meta.url.slice(0, import.meta.url.indexOf('/scripts/extensions/') + 1)
        : '../../../../',
    import.meta.url
);

async function safeImport(relPath) {
    try {
        return await import(new URL(relPath, stRootUrl).href);
    } catch {
        return null;
    }
}

const [scriptMod, extMod, worldInfoMod, slashCmdMod, slashParserMod] = await Promise.all([
    safeImport('script.js'),
    safeImport('scripts/extensions.js'),
    safeImport('scripts/world-info.js'),
    safeImport('scripts/slash-commands/SlashCommand.js'),
    safeImport('scripts/slash-commands/SlashCommandParser.js'),
]);

const extension_settings = extMod?.extension_settings || {};
const getContext = extMod?.getContext || (() => ({}));
const setExtensionPrompt = scriptMod?.setExtensionPrompt || (() => {});
const saveSettingsDebounced = scriptMod?.saveSettingsDebounced || (() => {});
const eventSource = scriptMod?.eventSource;
const event_types = scriptMod?.event_types || {};
const extension_prompt_types = scriptMod?.extension_prompt_types || { IN_CHAT: 1 };
const extension_prompt_roles = scriptMod?.extension_prompt_roles || { SYSTEM: 0 };

function getConfig() {
    if (!extension_settings[MODULE_NAME] || typeof extension_settings[MODULE_NAME] !== 'object') {
        extension_settings[MODULE_NAME] = { ...DEFAULT_CONFIG };
    }
    const cfg = extension_settings[MODULE_NAME];
    for (const [k, v] of Object.entries(DEFAULT_CONFIG)) {
        if (cfg[k] === undefined) cfg[k] = Array.isArray(v) ? [...v] : v;
    }
    if (!cfg.routing || typeof cfg.routing !== 'object') cfg.routing = { ...DEFAULT_ROUTING, rules: [] };
    return cfg;
}

function getRoutingView(cfg, entries = [], options) {
    return resolveRoutingConfig(cfg.routing, extension_settings.cultivation_rule_router, entries, options);
}

let panelView = null;
let capsuleView = null;
let lastSearchResult = null;
let cachedStBooks = [];
let cachedLocalBooks = [];
let currentRoute = null;
let generationController = null;

function clearScanState() {
    currentRoute = null;
    injectPromptFromResult(null, getConfig());
}

function resetGeneration() {
    generationController?.abort();
    generationController = null;
    clearScanState();
}

const entriesLoadedEvent = event_types.WORLDINFO_ENTRIES_LOADED;
if (eventSource && entriesLoadedEvent) {
    eventSource.on(entriesLoadedEvent, (payload) => {
        if (currentRoute) applyRouteToWorldInfo(payload, currentRoute);
    });
}
if (eventSource && event_types.GENERATION_ENDED) eventSource.on(event_types.GENERATION_ENDED, clearScanState);
for (const event of [event_types.GENERATION_STOPPED, event_types.CHAT_CHANGED]) {
    if (eventSource && event) eventSource.on(event, resetGeneration);
}

function setRouteVariables(ctx, result) {
    if (!ctx?.chatMetadata) return;
    const vars = ctx.chatMetadata.variables ??= {};
    vars['路由命中规则'] = JSON.stringify(result?.kept ?? []);
    vars['路由关联规则'] = JSON.stringify(result?.linked ?? []);
    vars['路由隐藏规则'] = JSON.stringify(result?.hidden ?? []);
    vars['路由激活规则'] = JSON.stringify([...(result?.kept ?? []), ...(result?.linked ?? [])]);
}

async function prepareRoute(cfg, messages, signal) {
    const routingView = getRoutingView(cfg);
    let { settings } = routingView;
    panelView?.syncRoutingSettings(routingView);
    if (!settings.enabled) return null;
    if (!settings.endpoint?.trim() || !settings.model?.trim()) {
        panelView?.syncRoutingResult({ reason: '请先填写路由 API 地址和模型。' });
        return null;
    }
    if (!eventSource || !entriesLoadedEvent || typeof worldInfoMod?.getSortedEntries !== 'function') {
        panelView?.syncRoutingResult({ error: '当前宿主没有提供世界书扫描接口。' });
        return null;
    }

    let timer;
    const requestController = new AbortController();
    const cancel = () => requestController.abort();
    signal.addEventListener('abort', cancel, { once: true });
    try {
        const entries = await worldInfoMod.getSortedEntries();
        if (signal.aborted) return null;
        if (routingView.source === 'legacy') {
            panelView?.syncRoutingSettings(getRoutingView(cfg, entries));
            settings = getRoutingView(cfg, entries, { includeLegacyKey: true }).settings;
        }
        const candidates = getRouteCandidates(entries, settings.rules);
        if (!candidates.length) {
            panelView?.syncRoutingResult({ reason: '当前世界书没有符合配置的路由候选。' });
            return null;
        }

        panelView?.syncRoutingResult({ reason: `正在判定 ${candidates.length} 条规则…` });
        const timeoutMs = Number(settings.timeoutMs) || DEFAULT_ROUTING.timeoutMs;
        timer = setTimeout(cancel, timeoutMs);
        const selected = await requestRouteSelection({
            candidates, messages, settings, signal: requestController.signal, request: requestFlashCompletion,
        });
        if (requestController.signal.aborted) return null;
        const result = buildRouteDecision(candidates, selected);
        panelView?.syncRoutingResult(result);
        return result;
    } catch (err) {
        if (!signal.aborted) {
            const error = requestController.signal.aborted ? '路由模型请求超时。' : (err?.message || '规则路由失败。');
            panelView?.syncRoutingResult({ error, reason: '本轮按语义检索和酒馆原有规则继续。' });
        }
        return null;
    } finally {
        clearTimeout(timer);
        signal.removeEventListener('abort', cancel);
    }
}

async function loadActiveStWorldbooks() {
    const out = [];
    if (!worldInfoMod || typeof worldInfoMod.loadWorldInfo !== 'function') return out;
    const names = new Set();
    if (Array.isArray(worldInfoMod.selected_world_info)) {
        worldInfoMod.selected_world_info.forEach((n) => n && names.add(String(n)));
    }
    const ctx = getContext();
    const charWorld = ctx?.characters?.[ctx?.characterId]?.data?.extensions?.world;
    if (charWorld) names.add(String(charWorld));

    for (const name of names) {
        try {
            const raw = await worldInfoMod.loadWorldInfo(name);
            if (!raw) continue;
            const parsed = parseWorldbookJson(raw, { bookId: `st:${name}`, bookName: name });
            out.push({ ...parsed, source: 'st', nativeWorld: name });
        } catch (err) {
            console.warn(`[LoreSense] Failed loading ST World Info "${name}":`, err);
        }
    }
    return out;
}

async function loadAllBooks() {
    const cfg = getConfig();
    cachedStBooks = await loadActiveStWorldbooks();
    const stored = await idbListBooks();
    cachedLocalBooks = stored.map((b) => ({ ...b, source: 'local' }));

    const allBooks = [...cachedStBooks, ...cachedLocalBooks];
    // Auto-enable discovered books only on first initialization (preserve explicit uncheck-all)
    if (!cfg.booksInitialized && cfg.enabledBookIds.length === 0 && allBooks.length > 0) {
        cfg.enabledBookIds = allBooks.map((b) => b.bookId);
        cfg.booksInitialized = true;
        saveSettingsDebounced();
    }
    return allBooks;
}

async function refreshBooksList() {
    const cfg = getConfig();
    const allBooks = await loadAllBooks();

    panelView?.sync({
        config: cfg,
        routingView: getRoutingView(cfg),
        books: allBooks.map((b) => ({
            bookId: b.bookId,
            bookName: b.bookName,
            source: b.source,
            count: Array.isArray(b.entries) ? b.entries.length : 0,
        })),
    });
    return allBooks;
}

function getManagedEntries(allBooks, cfg, route = null) {
    const enabledSet = new Set(cfg.enabledBookIds || []);
    const entries = [];
    for (const b of allBooks) {
        if (!enabledSet.has(b.bookId)) continue;
        if (Array.isArray(b.entries)) {
            for (const e of b.entries) {
                if (route && b.source === 'st') {
                    const key = getRouteKey(b.nativeWorld, e.uid);
                    if (route.allowedKeys.has(key) || route.deniedKeys.has(key)) continue;
                }
                entries.push(e._bookSource === b.source ? e : { ...e, _bookSource: b.source });
            }
        }
    }
    return entries;
}

function injectPromptFromResult(result, cfg) {
    if (!result || result.skipped) {
        setExtensionPrompt(PROMPT_TAG, '', extension_prompt_types.IN_CHAT, Number(cfg.depth ?? 3), false, extension_prompt_roles.SYSTEM);
        return;
    }
    const packed = packWorldbookEntries({
        pinned: result.pinned,
        selected: result.selected,
        maxTotalChars: cfg.maxTotalChars,
        includeConstantInInjection: cfg.includeConstantInInjection ?? 'local',
    });
    const formatted = formatPromptPayload(packed.injectedEntries, {
        xmlTag: PROMPT_TAG,
        defaultDepth: Number(cfg.depth ?? 3),
    });
    setExtensionPrompt(
        PROMPT_TAG,
        formatted.text,
        extension_prompt_types.IN_CHAT,
        formatted.depth,
        false,
        extension_prompt_roles.SYSTEM
    );
}

/**
 * SillyTavern Generate Interceptor (registered via manifest.json `generate_interceptor`)
 */
globalThis.loreRouterGenerateInterceptor = async function loreRouterGenerateInterceptor(chat, _contextSize, abort, type) {
    const cfg = getConfig();
    if (type === 'quiet') return;
    resetGeneration();
    lastSearchResult = null;

    generationController = new AbortController();
    const { signal } = generationController;
    const ctx = getContext();
    const chatId = String(ctx?.chatId || 'default');
    const messages = Array.isArray(chat) ? chat : (ctx?.chat || []);
    panelView?.syncRoutingResult(null);
    let route = null;

    try {
        if (type !== 'impersonate') {
            setRouteVariables(ctx, null);
            route = await prepareRoute(cfg, messages, signal);
            if (signal.aborted) return abort(true);
        }
        if (!cfg.enabled) {
            capsuleView?.update({ state: 'paused' });
            return;
        }
        const allBooks = await loadAllBooks();
        if (signal.aborted) return abort(true);
        const entries = getManagedEntries(allBooks, cfg, route);
        if (!entries.length) {
            capsuleView?.update({ state: 'done', selected: [], tookMs: 0, modeUsed: 'local', reason: '本轮没有交给语义检索的世界书条目' });
            return;
        }

        capsuleView?.update({ state: 'searching' });
        const runtimeState = await idbGetChatRuntimeState(chatId);
        if (signal.aborted) return abort(true);
        const result = await runSemanticWorldbookSearch({
            entries,
            chatMessages: messages,
            runtimeState,
            config: cfg,
            fetchImpl: fetchModelForHost,
            signal,
            context: {
                chatId,
                charName: ctx?.name2 || '',
                userName: ctx?.name1 || '',
                sceneNote: ctx?.chatMetadata?.note_prompt || '',
            },
        });

        if (signal.aborted) return abort(true);
        lastSearchResult = result;
        injectPromptFromResult(result, cfg);
        await idbSaveChatRuntimeState(chatId, result.nextRuntimeState);
        await idbAppendRunLog({
            chatId,
            modeUsed: result.modeUsed,
            tookMs: result.tookMs,
            hitCount: result.selected.length,
            reused: result.reused,
        });

        if (signal.aborted) return abort(true);
        capsuleView?.update({
            state: 'done',
            selected: result.selected,
            dropped: result.dropped,
            tookMs: result.tookMs,
            modeUsed: result.modeUsed,
            reused: result.reused,
            intentRewrite: result.intentRewrite,
            mutedIds: result.nextRuntimeState.mutedIds,
            reason: result.reason,
        });
    } catch (err) {
        if (signal.aborted) return abort(true);
        console.warn('[LoreRouter] Semantic search error:', err);
        injectPromptFromResult(null, cfg);
        capsuleView?.update({ state: 'error', error: err?.message || '未知错误' });
    } finally {
        if (!signal.aborted && route) {
            currentRoute = route;
            setRouteVariables(ctx, route);
        }
    }
};

function createUiController() {
    return {
        onUpdateRouting(patch) {
            const cfg = getConfig();
            if (patch.source === undefined && getRoutingView(cfg).source === 'local') cfg.routing.source = 'local';
            Object.assign(cfg.routing, patch);
            saveSettingsDebounced();
            return getRoutingView(cfg);
        },
        async onLoadRoutingEntries() {
            if (typeof worldInfoMod?.getSortedEntries !== 'function') throw new Error('当前宿主无法读取原生世界书。');
            const entries = await worldInfoMod.getSortedEntries();
            return entries.filter(entry => entry?.comment?.trim()).map(entry => ({
                book: entry.world,
                name: entry.comment,
                uid: entry.uid,
                keys: entry.key,
                constant: Boolean(entry.constant),
                disabled: Boolean(entry.disable),
            }));
        },
        async onImportRouterConfig(data) {
            const cfg = getConfig();
            const { settings, count } = importRuleRouterConfig(data, cfg.routing);
            cfg.routing = { ...settings, source: 'local' };
            saveSettingsDebounced();
            await refreshBooksList();
            return { count, routingView: getRoutingView(cfg) };
        },
        onUpdateConfig(patch) {
            const cfg = getConfig();
            for (const [k, v] of Object.entries(patch || {})) {
                if (v === undefined && k in DEFAULT_CONFIG) {
                    const def = DEFAULT_CONFIG[k];
                    cfg[k] = Array.isArray(def) ? [...def] : (def && typeof def === 'object' ? { ...def } : def);
                } else {
                    cfg[k] = v;
                }
            }
            saveSettingsDebounced();
            clearSwipeCache();
            refreshBooksList();
        },
        onToggleBook(bookId, checked) {
            const cfg = getConfig();
            const set = new Set(cfg.enabledBookIds || []);
            if (checked) set.add(bookId);
            else set.delete(bookId);
            cfg.enabledBookIds = Array.from(set);
            cfg.booksInitialized = true;
            saveSettingsDebounced();
            clearSwipeCache();
            refreshBooksList();
        },
        async onImportBookJson(rawText, nameHint) {
            const parsed = parseWorldbookJson(rawText, { bookName: nameHint });
            await idbSaveBook(parsed);
            const cfg = getConfig();
            if (!cfg.enabledBookIds.includes(parsed.bookId)) {
                cfg.enabledBookIds.push(parsed.bookId);
                saveSettingsDebounced();
            }
            clearSwipeCache();
            await refreshBooksList();
        },
        async onDeleteBook(bookId) {
            await idbDeleteBook(bookId);
            const cfg = getConfig();
            cfg.enabledBookIds = (cfg.enabledBookIds || []).filter((id) => id !== bookId);
            saveSettingsDebounced();
            clearSwipeCache();
            await refreshBooksList();
        },
        async onLoadDemoBook() {
            const demoUrl = new URL('./examples/demo-worldbook.json', import.meta.url).href;
            const res = await fetch(demoUrl);
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            const text = await res.text();
            await this.onImportBookJson(text, '雾港编年史（演示世界书）');
        },
        async onRunSandboxTest(queryText) {
            const cfg = getConfig();
            const allBooks = await loadAllBooks();
            const entries = getManagedEntries(allBooks, cfg);
            return await runSemanticWorldbookSearch({
                entries,
                chatMessages: [{ is_user: true, name: getContext()?.name1 || '玩家', mes: queryText }],
                config: { ...cfg, bypassCache: true },
                fetchImpl: fetchModelForHost,
                context: { charName: getContext()?.name2 || '角色', userName: getContext()?.name1 || '玩家' },
            });
        },
        async onToggleMute(entryId, shouldMute) {
            const cfg = getConfig();
            const chatId = String(getContext()?.chatId || 'default');
            const st = await idbGetChatRuntimeState(chatId);
            const set = new Set(st.mutedIds || []);
            if (shouldMute) set.add(entryId);
            else set.delete(entryId);
            st.mutedIds = Array.from(set);
            await idbSaveChatRuntimeState(chatId, st);
            clearSwipeCache();
            if (lastSearchResult) {
                const filtered = {
                    ...lastSearchResult,
                    selected: lastSearchResult.selected.filter((s) => !set.has(s.id)),
                };
                injectPromptFromResult(filtered, cfg);
                capsuleView?.update({
                    state: 'done',
                    selected: lastSearchResult.selected,
                    dropped: lastSearchResult.dropped,
                    tookMs: lastSearchResult.tookMs,
                    modeUsed: lastSearchResult.modeUsed,
                    mutedIds: st.mutedIds,
                });
            }
        },
        async onExportSnapshot() {
            const json = await exportAllSnapshotJson();
            const blob = new Blob([json], { type: 'application/json' });
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = `loresense-snapshot-${new Date().toISOString().slice(0, 10)}.json`;
            a.click();
            setTimeout(() => URL.revokeObjectURL(url), 1000);
        },
        async onImportSnapshot(jsonStr) {
            const res = await importSnapshotJson(jsonStr);
            clearSwipeCache();
            await refreshBooksList();
            return res;
        },
    };
}

function registerSlashCommands() {
    const SlashCommand = slashCmdMod?.SlashCommand;
    const SlashCommandParser = slashParserMod?.SlashCommandParser;
    if (!SlashCommand || !SlashCommandParser) return;
    try {
        SlashCommandParser.addCommandObject(
            SlashCommand.fromProps({
                name: 'lorerouter',
                helpString: 'LoreRouter 语义世界书 /lorerouter open | status | clear | test <文本>',
                callback: async (_args, value) => {
                    const input = String(value || '').trim();
                    if (input === 'open') {
                        const doc = globalThis.document;
                        if (doc && openSettingsEntry(doc)) return '';
                        return '打开顶部「扩展」，展开「LoreRouter 语义世界书」。';
                    }
                    if (input === 'clear') {
                        clearSwipeCache();
                        const chatId = String(getContext()?.chatId || 'default');
                        await idbSaveChatRuntimeState(chatId, { stickyMap: {}, cooldownMap: {}, mutedIds: [] });
                        return 'LoreRouter 缓存与本局粘性、冷却状态已清空。';
                    }
                    if (input.startsWith('test ')) {
                        const q = input.slice(5).trim();
                        const res = await createUiController().onRunSandboxTest(q);
                        return `LoreRouter 试跑命中 ${res.selected.length} 条 (${res.tookMs}ms · ${res.modeUsed})：${res.selected.map((s) => s.title).join('、') || '无'}`;
                    }
                    const cfg = getConfig();
                    return `LoreRouter ${cfg.enabled ? '已启用' : '已暂停'} · 模式=${cfg.mode} · 深度=@D${cfg.depth} · 最近命中=${lastSearchResult?.selected?.length ?? 0} 条`;
                },
            })
        );
    } catch (err) {
        console.warn('[LoreRouter] Slash command registration skipped:', err);
    }
}

async function initExtension() {
    const controller = createUiController();
    panelView = mountSettingsEntry(document, content => mountLoreSensePanel(content, controller));

    // Mount live status capsule above chat input area
    const formHost = document.getElementById('send_form') || document.getElementById('form_sheld');
    if (formHost && formHost.parentNode) {
        const capHost = document.createElement('div');
        capHost.id = 'lorerouter_capsule_host';
        formHost.parentNode.insertBefore(capHost, formHost);
        capsuleView = mountStatusCapsule(capHost, controller);
    }

    registerSlashCommands();

    if (eventSource && event_types.CHAT_CHANGED) {
        eventSource.on(event_types.CHAT_CHANGED, () => {
            clearSwipeCache();
            lastSearchResult = null;
            panelView?.syncRoutingResult(null);
            refreshBooksList();
            capsuleView?.update({ state: getConfig().enabled ? 'idle' : 'paused' });
        });
    }
    await requestPersistentStorage();
    await refreshBooksList();
}

if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', initExtension);
    } else {
        initExtension();
    }
}
