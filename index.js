/**
 * LoreRouter - semantic worldbooks and rule routing for SillyTavern and TauriTavern.
 */

import { parseWorldbookJson } from './engine/worldbook_adapter.js';
import {
    idbGetChatRuntimeState,
    idbSaveChatRuntimeState,
} from './engine/storage.js';
import { runSemanticWorldbookSearch, clearSwipeCache } from './engine/retrieval_engine.js';
import { packWorldbookEntries } from './engine/injector.js';
import { getRouteKey, getRouteCandidates, buildRouteDecision, applyRouteToWorldInfo, requestRouteSelection } from './engine/rule_router.js';
import { DEFAULT_ROUTING, fetchModelForHost, requestFlashCompletion, resolveRoutingConfig, saveRoutingRuleEdit, upgradeRoutingConfig } from './engine/routing_config.js';
import { listNativeWorldbooks } from './engine/native_books.js';
import { applySemanticHitsToWorldInfo } from './engine/native_injection.js';
import { mountLoreSensePanel } from './ui/panel.js';
import { bindPopupBackdrop, mountSettingsEntry, mountWandEntry, openSettingsEntry } from './ui/settings_entry.js';

const MODULE_NAME = 'st_lore_router';

const DEFAULT_CONFIG = {
    enabled: true,
    mode: 'auto',
    llmIntentRewrite: false,
    maxTotalChars: 16000,
    timeoutMs: 2500,
    vibeFloor: 0.25,
    scanDepth: 2,
    embeddingBase: '',
    embeddingModel: '',
    embeddingKey: '',
    rerankFormat: 'rerank',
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
const saveSettingsDebounced = scriptMod?.saveSettingsDebounced || (() => {});
const eventSource = scriptMod?.eventSource;
const event_types = scriptMod?.event_types || {};

function getConfig() {
    if (!extension_settings[MODULE_NAME] || typeof extension_settings[MODULE_NAME] !== 'object') {
        extension_settings[MODULE_NAME] = { ...DEFAULT_CONFIG };
    }
    const cfg = extension_settings[MODULE_NAME];
    for (const [k, v] of Object.entries(DEFAULT_CONFIG)) {
        if (cfg[k] === undefined) cfg[k] = Array.isArray(v) ? [...v] : v;
    }
    const decisionKey = [cfg.decisionKeys, cfg.decisionKey, cfg.decisionApiKey]
        .flat()
        .flatMap(value => String(value || '').split(/[\r\n,;]+/))
        .map(key => key.trim())
        .find(key => key && !/^\*+$/.test(key)) || '';
    if (cfg.decisionKey !== decisionKey || Object.hasOwn(cfg, 'decisionKeys') || Object.hasOwn(cfg, 'decisionApiKey')) {
        cfg.decisionKey = decisionKey;
        delete cfg.decisionKeys;
        delete cfg.decisionApiKey;
        saveSettingsDebounced();
    }
    cfg.routing = upgradeRoutingConfig(cfg.routing && typeof cfg.routing === 'object' ? cfg.routing : {});
    return cfg;
}

function getRoutingView(cfg, entries = [], options) {
    return resolveRoutingConfig(cfg.routing, extension_settings.cultivation_rule_router, entries, options);
}

let panelView = null;
let lastSearchResult = null;
let bookCatalog = [];
let booksRequest = null;
let booksError = '';
let routingEntries = [];
let currentRoute = null;
let currentSemanticEntries = [];
let generationController = null;
let openPanel = null;

function clearScanState() {
    currentRoute = null;
    currentSemanticEntries = [];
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
        if (currentSemanticEntries.length) applySemanticHitsToWorldInfo(payload, currentSemanticEntries, currentRoute);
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

async function prepareRoute(cfg, messages, signal, readNativeEntries) {
    let { settings } = getRoutingView(cfg);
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
        const entries = await readNativeEntries();
        if (signal.aborted) return null;
        routingEntries = entries;
        panelView?.syncRoutingSettings(getRoutingView(cfg, entries));
        settings = getRoutingView(cfg, entries, { includeLegacyKey: true }).settings;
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

function syncSettingsPanel() {
    if (!panelView) return;
    const cfg = getConfig();
    panelView.sync({
        config: cfg,
        routingView: getRoutingView(cfg, routingEntries),
        books: bookCatalog,
        booksLoading: Boolean(booksRequest),
        booksError,
    });
}

function refreshBooksList(refresh = false) {
    if (booksRequest) return booksRequest;
    booksError = '';
    booksRequest = listNativeWorldbooks(worldInfoMod, getContext(), { refresh }).then((catalog) => {
        bookCatalog = catalog.map(({ name, active, sources }) => ({
            bookId: `st:${name}`, bookName: name, active, sources, source: 'st',
        }));
    }).catch(error => {
        booksError = error?.message || '读取世界书列表失败。';
    }).finally(() => {
        booksRequest = null;
        syncSettingsPanel();
    });
    syncSettingsPanel();
    return booksRequest;
}

async function loadSemanticEntries(cfg, route = null, readNativeEntries = () => worldInfoMod?.getSortedEntries?.()) {
    const allowed = new Set(cfg.enabledBookIds);
    const selectAllActive = !cfg.booksInitialized && allowed.size === 0;
    if (!selectAllActive && !allowed.size) return [];
    const native = await readNativeEntries();
    if (!Array.isArray(native)) return [];
    const byWorld = new Map();
    for (const entry of native) {
        const world = entry?.world;
        if (typeof world !== 'string' || !world || entry.uid == null) continue;
        if (!selectAllActive && !allowed.has('st:' + world)) continue;
        const key = getRouteKey(world, entry.uid);
        if (route?.allowedKeys.has(key) || route?.deniedKeys.has(key)) continue;
        if (!byWorld.has(world)) byWorld.set(world, new Map());
        if (!byWorld.get(world).has(key)) byWorld.get(world).set(key, entry);
    }
    return [...byWorld].flatMap(([world, records]) =>
        parseWorldbookJson([...records.values()], { bookId: 'st:' + world, bookName: world }).entries
            .map(entry => ({ ...entry, _bookSource: 'st', _nativeWorld: world })));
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
    panelView?.syncSemanticResult(null);
    let route = null;
    let semanticEntries = [];
    let nativeEntriesRequest;
    const readNativeEntries = () => nativeEntriesRequest ??= worldInfoMod?.getSortedEntries?.();

    try {
        if (type !== 'impersonate') {
            setRouteVariables(ctx, null);
            route = await prepareRoute(cfg, messages, signal, readNativeEntries);
            if (signal.aborted) return abort(true);
        }
        if (!cfg.enabled) {
            panelView?.syncSemanticResult({ state: 'paused', reason: '语义检索已关闭。' });
            return;
        }
        const entries = await loadSemanticEntries(cfg, route, readNativeEntries);
        if (signal.aborted) return abort(true);
        if (!entries.length) {
            panelView?.syncSemanticResult({ state: 'done', selected: [], tookMs: 0, modeUsed: 'local', reason: '本轮没有交给语义检索的世界书条目。' });
            return;
        }

        panelView?.syncSemanticResult({ state: 'searching' });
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
        const packed = packWorldbookEntries({ selected: result.selected, maxTotalChars: cfg.maxTotalChars });
        await idbSaveChatRuntimeState(chatId, result.nextRuntimeState);
        if (signal.aborted) return abort(true);
        semanticEntries = packed.injectedEntries;
        lastSearchResult = {
            ...result,
            state: 'done',
            selected: semanticEntries,
            dropped: [...result.dropped, ...packed.overflowedEntries.map(item => ({ ...item, reason: '超出语义检索字数上限' }))],
            mutedIds: result.nextRuntimeState.mutedIds,
        };
        panelView?.syncSemanticResult(lastSearchResult);
    } catch (err) {
        if (signal.aborted) return abort(true);
        console.warn('[LoreRouter] Semantic search error:', err);
        panelView?.syncSemanticResult({ state: 'error', error: err?.message || '语义检索失败。' });
    } finally {
        if (!signal.aborted) {
            currentRoute = route;
            currentSemanticEntries = semanticEntries;
            if (route) setRouteVariables(ctx, route);
        }
    }
};

function createUiController() {
    return {
        onUpdateRouting(patch) {
            const cfg = getConfig();
            for (const [key, value] of Object.entries(patch)) {
                if (key !== 'rules' && Object.hasOwn(DEFAULT_ROUTING, key)) cfg.routing[key] = value;
            }
            saveSettingsDebounced();
            return getRoutingView(cfg, routingEntries);
        },
        onSetRoutingRule(rule) {
            const cfg = getConfig();
            saveRoutingRuleEdit(cfg.routing, rule);
            saveSettingsDebounced();
            return getRoutingView(cfg, routingEntries);
        },
        onRemoveRoutingRule(rule) {
            const cfg = getConfig();
            saveRoutingRuleEdit(cfg.routing, rule, true);
            saveSettingsDebounced();
            return getRoutingView(cfg, routingEntries);
        },
        async onLoadRoutingEntries() {
            if (typeof worldInfoMod?.getSortedEntries !== 'function') throw new Error('当前宿主无法读取原生世界书。');
            const entries = await worldInfoMod.getSortedEntries();
            routingEntries = entries;
            panelView?.syncRoutingSettings(getRoutingView(getConfig(), entries));
            return entries.filter(entry => entry?.comment?.trim()).map(entry => ({
                book: entry.world,
                name: entry.comment,
                uid: entry.uid,
                keys: entry.key,
                constant: Boolean(entry.constant),
                disabled: Boolean(entry.disable),
            }));
        },
        onScanWorldbooks: () => refreshBooksList(true),
        onUpdateConfig(patch) {
            const cfg = getConfig();
            for (const [key, value] of Object.entries(patch)) {
                cfg[key] = value === undefined && Object.hasOwn(DEFAULT_CONFIG, key) ? DEFAULT_CONFIG[key] : value;
            }
            saveSettingsDebounced();
            clearSwipeCache();
            syncSettingsPanel();
        },
        onToggleBook(bookId, checked) {
            const cfg = getConfig();
            const selected = new Set(!cfg.booksInitialized && cfg.enabledBookIds.length === 0
                ? bookCatalog.filter(book => book.active).map(book => book.bookId) : cfg.enabledBookIds);
            if (checked) selected.add(bookId);
            else selected.delete(bookId);
            cfg.enabledBookIds = [...selected];
            cfg.booksInitialized = true;
            saveSettingsDebounced();
            clearSwipeCache();
            syncSettingsPanel();
        },
        async onRunSandboxTest(queryText) {
            const cfg = getConfig();
            const entries = await loadSemanticEntries(cfg);
            return runSemanticWorldbookSearch({
                entries,
                chatMessages: [{ is_user: true, name: getContext()?.name1 || '玩家', mes: queryText }],
                config: { ...cfg, bypassCache: true },
                fetchImpl: fetchModelForHost,
                context: { charName: getContext()?.name2 || '角色', userName: getContext()?.name1 || '玩家' },
            });
        },
        async onToggleMute(entryId, shouldMute) {
            const chatId = String(getContext()?.chatId || 'default');
            const previous = await idbGetChatRuntimeState(chatId);
            const muted = new Set(previous.mutedIds);
            if (shouldMute) muted.add(entryId);
            else muted.delete(entryId);
            const mutedIds = [...muted];
            await idbSaveChatRuntimeState(chatId, { ...previous, mutedIds });
            clearSwipeCache();
            if (lastSearchResult) {
                lastSearchResult = { ...lastSearchResult, mutedIds };
                panelView?.syncSemanticResult(lastSearchResult);
            }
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
                helpString: 'LoreRouter语义世界书 /lorerouter open | status | clear | test <文本>',
                callback: async (_args, value) => {
                    const input = String(value || '').trim();
                    if (input === 'open') {
                        if (openPanel) {
                            void openPanel();
                            return '';
                        }
                        const doc = globalThis.document;
                        if (doc && openSettingsEntry(doc)) return '';
                        return '打开顶部「扩展」，展开「LoreRouter语义世界书」。';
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
                    return `LoreRouter ${cfg.enabled ? '已启用' : '已暂停'} · 模式=${cfg.mode} · 最近命中=${lastSearchResult?.selected?.length ?? 0} 条`;
                },
            })
        );
    } catch (err) {
        console.warn('[LoreRouter] Slash command registration skipped:', err);
    }
}

async function initExtension() {
    const controller = createUiController();
    const dialog = document.createElement('dialog');
    if (typeof dialog.showModal === 'function') {
        dialog.className = 'lr-dialog';
        dialog.setAttribute('aria-label', 'LoreRouter语义世界书');
        panelView = mountLoreSensePanel(dialog, { ...controller, onClose: () => dialog.close() });
        bindPopupBackdrop(dialog);
        document.body.append(dialog);
        openPanel = async () => {
            if (dialog.open) return;
            try {
                dialog.showModal();
                void refreshBooksList();
                await panelView.activate(undefined, { refresh: true });
            } catch (error) {
                console.warn('[LoreRouter] Settings panel failed to open:', error);
            }
        };
        mountSettingsEntry(document, () => null, openPanel);
        mountWandEntry(document, openPanel);
    } else {
        panelView = mountSettingsEntry(document, content => mountLoreSensePanel(content, controller));
        panelView?.activate();
    }

    registerSlashCommands();

    if (eventSource && event_types.CHAT_CHANGED) {
        eventSource.on(event_types.CHAT_CHANGED, () => {
            clearSwipeCache();
            routingEntries = [];
            lastSearchResult = null;
            panelView?.syncRoutingResult(null);
            panelView?.syncSemanticResult(null);
            void refreshBooksList();
        });
    }
    await refreshBooksList();
}

if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', initExtension);
    } else {
        initExtension();
    }
}
