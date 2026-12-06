/**
 * LoreRouter - Native DOM UI Controller
 * Works identically inside SillyTavern and standalone ui/preview.html.
 */

const DRIVE_MODES = [
    { value: 'auto', label: '自动' },
    { value: 'hybrid', label: 'Hybrid' },
    { value: 'rerank', label: 'Rerank' },
    { value: 'decision', label: 'Decision' },
    { value: 'local', label: '纯本地' },
];

const CHAR_CAP_TIERS = [
    { value: 16000, label: '宽松 16k' },
    { value: 32000, label: '超大 32k' },
    { value: 0, label: '不限' },
];

const ENGINE_LABELS = {
    paused: '已暂停',
    local: '纯本地',
    rerank: 'Rerank',
    decision: 'Decision',
    hybrid: 'Hybrid',
};

const SOURCE_BADGE_MAP = {
    semantic: { label: '语义', kind: 'semantic' },
    rerank: { label: '语义', kind: 'semantic' },
    decision: { label: '语义', kind: 'semantic' },
    keyword: { label: '关键词', kind: 'keyword' },
    bm25: { label: '关键词', kind: 'keyword' },
    two_hop: { label: '2-Hop', kind: 'twohop' },
    twohop: { label: '2-Hop', kind: 'twohop' },
    sticky: { label: '粘性', kind: 'sticky' },
    constant: { label: '蓝灯', kind: 'sticky' },
};

function el(tag, attrs = {}, children = []) {
    const node = document.createElement(tag);
    for (const [key, val] of Object.entries(attrs || {})) {
        if (val === undefined || val === null || val === false) continue;
        if (key === 'className') node.className = String(val);
        else if (key === 'text') node.textContent = String(val);
        else if (key === 'dataset' && typeof val === 'object') {
            for (const [dk, dv] of Object.entries(val)) {
                if (dv !== undefined && dv !== null) node.dataset[dk] = String(dv);
            }
        } else if (key.startsWith('on') && typeof val === 'function') {
            node.addEventListener(key.slice(2).toLowerCase(), val);
        } else if (key in node && key !== 'list' && key !== 'type') {
            node[key] = val;
        } else {
            node.setAttribute(key, val === true ? '' : String(val));
        }
    }
    const list = Array.isArray(children) ? children : [children];
    for (const child of list) {
        if (child === null || child === undefined || child === false) continue;
        node.appendChild(
            typeof child === 'string' || typeof child === 'number'
                ? document.createTextNode(String(child))
                : child
        );
    }
    return node;
}

function fmtScore(v) {
    if (typeof v !== 'number' || Number.isNaN(v)) return '--';
    return v.toFixed(2);
}

function fmtSec(ms) {
    if (typeof ms !== 'number' || Number.isNaN(ms) || ms < 0) return '0.00s';
    return `${(ms / 1000).toFixed(2)}s`;
}

function detectEngineKey(cfg) {
    if (!cfg?.enabled) return 'paused';
    const mode = String(cfg.mode || 'auto').toLowerCase();
    const hasRerank = Boolean((cfg.rerankBase || cfg.rerankApiUrl) && (cfg.rerankModel || cfg.rerankKey));
    const hasDecision = Boolean(cfg.decisionKeys || cfg.decisionKey || cfg.decisionBase);
    if (mode === 'local') return 'local';
    if (mode === 'rerank') return hasRerank ? 'rerank' : 'local';
    if (mode === 'decision') return hasDecision ? 'decision' : 'local';
    if (hasRerank && hasDecision) return 'hybrid';
    if (hasDecision) return 'decision';
    if (hasRerank) return 'rerank';
    return 'local';
}

function renderHitCard(hit, { mutedIds = new Set(), onToggleMute }) {
    const id = String(hit.id ?? hit.entry?.id ?? '');
    const isMuted = mutedIds.has(id);
    const sources = Array.isArray(hit.sources) && hit.sources.length ? hit.sources : ['semantic'];
    const uniqueBadges = [];
    const seenKinds = new Set();
    for (const s of sources) {
        const info = SOURCE_BADGE_MAP[String(s).toLowerCase()] || { label: String(s), kind: 'semantic' };
        const dedupeKey = `${info.kind}:${info.label}`;
        if (!seenKinds.has(dedupeKey)) {
            seenKinds.add(dedupeKey);
            uniqueBadges.push(info);
        }
    }

    const scorePills = [];
    if (hit.scores) {
        if (typeof hit.scores.rel === 'number') {
            scorePills.push(el('span', { className: 'loresense-score-pill' }, ['相关 ', el('strong', { text: fmtScore(hit.scores.rel) })]));
        }
        if (typeof hit.scores.vibe === 'number') {
            scorePills.push(el('span', { className: 'loresense-score-pill' }, ['氛围 ', el('strong', { text: fmtScore(hit.scores.vibe) })]));
        }
        if (typeof hit.scores.need === 'number') {
            scorePills.push(el('span', { className: 'loresense-score-pill' }, ['必要 ', el('strong', { text: fmtScore(hit.scores.need) })]));
        }
    } else if (typeof hit.score === 'number') {
        scorePills.push(el('span', { className: 'loresense-score-pill' }, ['分值 ', el('strong', { text: fmtScore(hit.score) })]));
    }
    const chars = hit.entry?.chars ?? hit.entry?.content?.length ?? 0;
    if (chars > 0) {
        scorePills.push(el('span', { className: 'loresense-score-pill' }, [`${chars} 字`]));
    }

    return el('div', { className: 'loresense-hit-item', dataset: { blocked: isMuted ? 'true' : 'false' } }, [
        el('div', { className: 'loresense-hit-top' }, [
            el('div', { className: 'loresense-hit-title-wrap' }, [
                el('div', { className: 'loresense-hit-title', text: hit.title || hit.entry?.title || id }),
                el('div', { className: 'loresense-badges' }, [
                    ...uniqueBadges.map((b) => el('span', { className: 'loresense-badge', dataset: { kind: b.kind }, text: b.label })),
                    isMuted ? el('span', { className: 'loresense-badge', dataset: { kind: 'blocked' }, text: '已屏蔽' }) : null,
                ]),
            ]),
            typeof onToggleMute === 'function'
                ? el('button', {
                    type: 'button',
                    className: `loresense-btn loresense-btn-xs ${isMuted ? '' : 'loresense-btn-danger'}`,
                    text: isMuted ? '取消屏蔽' : '本轮屏蔽',
                    onClick: (e) => {
                        e.stopPropagation();
                        onToggleMute(id, !isMuted);
                    },
                })
                : null,
        ]),
        scorePills.length ? el('div', { className: 'loresense-scores' }, scorePills) : null,
        hit.reason ? el('div', { className: 'loresense-hit-reason', text: hit.reason }) : null,
    ]);
}

/**
 * Mount the single-line Live Status Capsule + expandable Hit Review Drawer.
 */
export function mountStatusCapsule(hostEl, controller) {
    const root = el('div', { className: 'loresense-capsule-root' });
    const wrap = el('div', { className: 'loresense-capsule-wrap' });
    const dot = el('span', { className: 'loresense-dot', dataset: { state: 'idle' } });
    const label = el('span', { className: 'loresense-capsule-text', text: 'LoreRouter · 就绪，发送对话后显示命中状态' });
    const caret = el('span', { className: 'loresense-capsule-caret', text: '▾' });
    const drawer = el('div', { className: 'loresense-drawer', hidden: true });

    let expanded = false;
    let searchingTimer = null;
    let searchingStart = 0;

    const bar = el('button', {
        type: 'button',
        className: 'loresense-capsule-bar',
        'aria-expanded': 'false',
        onClick: () => {
            expanded = !expanded;
            bar.setAttribute('aria-expanded', String(expanded));
            drawer.hidden = !expanded;
        },
    }, [
        el('span', { className: 'loresense-capsule-left' }, [dot, label]),
        caret,
    ]);

    wrap.appendChild(bar);
    wrap.appendChild(drawer);
    root.appendChild(wrap);
    hostEl.appendChild(root);

    function stopTimer() {
        if (searchingTimer) {
            clearInterval(searchingTimer);
            searchingTimer = null;
        }
    }

    function update(snapshot = {}) {
        stopTimer();
        const state = snapshot.state || 'idle';
        dot.dataset.state = state;

        if (state === 'paused') {
            label.textContent = 'LoreRouter · 已暂停';
            drawer.replaceChildren(el('div', { className: 'loresense-drawer-empty', text: '插件已暂停，开启后自动感知语义。' }));
            return;
        }

        if (state === 'searching') {
            searchingStart = Date.now();
            const tick = () => {
                const sec = ((Date.now() - searchingStart) / 1000).toFixed(1);
                label.textContent = `LoreRouter 语义感知中… ${sec}s`;
            };
            tick();
            searchingTimer = setInterval(tick, 100);
            return;
        }

        if (state === 'error') {
            label.textContent = `LoreRouter · ${snapshot.error || '检索异常，已降级'}`;
            return;
        }

        const hits = Array.isArray(snapshot.selected) ? snapshot.selected : [];
        const dropped = Array.isArray(snapshot.dropped) ? snapshot.dropped : [];
        const mutedIds = new Set(Array.isArray(snapshot.mutedIds) ? snapshot.mutedIds.map(String) : []);
        const engineName = ENGINE_LABELS[snapshot.modeUsed] || snapshot.modeUsed || 'Local';
        const reusedTag = snapshot.reused ? ' · Swipe缓存' : '';
        const intentTag = snapshot.intentRewrite?.used ? ' · 意图拆解' : '';

        label.textContent = hits.length > 0
            ? `LoreRouter · 命中 ${hits.length} 条 (${fmtSec(snapshot.tookMs)} · ${engineName}${intentTag}${reusedTag})`
            : `LoreRouter · 本轮未触发新条目 (${fmtSec(snapshot.tookMs)} · ${engineName})`;

        const nodes = [];
        if (snapshot.intentRewrite?.used) {
            nodes.push(el('div', {
                className: 'loresense-toast',
                text: `意图拆解：${snapshot.intentRewrite.intent || ''}${snapshot.intentRewrite.entities?.length ? ` [${snapshot.intentRewrite.entities.join('、')}]` : ''}`,
            }));
        }

        if (hits.length === 0) {
            nodes.push(el('div', { className: 'loresense-drawer-empty', text: snapshot.reason || '当前对话未触发绿灯世界书。' }));
        } else {
            for (const hit of hits) {
                nodes.push(renderHitCard(hit, {
                    mutedIds,
                    onToggleMute: (id, shouldMute) => controller?.onToggleMute?.(id, shouldMute),
                }));
            }
        }

        const vetoed = dropped.filter((d) => String(d.reason || '').includes('氛围'));
        if (vetoed.length > 0) {
            nodes.push(el('div', {
                className: 'loresense-hint',
                text: `防出戏已拦截 ${vetoed.length} 条：${vetoed.map((v) => v.title).join('、')}`,
            }));
        }

        drawer.replaceChildren(...nodes);
    }

    return {
        root,
        update,
        setExpanded(v) {
            expanded = Boolean(v);
            bar.setAttribute('aria-expanded', String(expanded));
            drawer.hidden = !expanded;
        },
        destroy() {
            stopTimer();
            root.remove();
        },
    };
}

function makeDetails(title, children, attrs = {}) {
    return el('details', { className: 'loresense-details', ...attrs }, [
        el('summary', { className: 'loresense-details-summary' }, [
            title,
            el('span', { className: 'loresense-details-chevron', text: '▸', 'aria-hidden': 'true' }),
        ]),
        el('div', { className: 'loresense-details-body' }, children),
    ]);
}

function mountRoutingSection(controller, showToast) {
    const button = (text, onClick, style = '') => el('button', {
        type: 'button', className: `loresense-btn ${style}`, text, onClick,
    });
    const field = (text, control) => {
        control.setAttribute('aria-label', text);
        return el('label', { className: 'loresense-field' }, [el('span', { className: 'loresense-field-label', text }), control]);
    };
    let settings = {};
    let source = 'local';
    let hasLegacyConfig = false;
    let nativeEntries = [];
    let entriesLoaded = false;
    let editing = null;
    let linkedNames = [];

    const enabled = el('input', {
        type: 'checkbox',
        onChange: async () => {
            if (await updateSettings({ [source === 'legacy' ? 'legacyEnabled' : 'enabled']: enabled.checked })) {
                if (source === 'local' && enabled.checked && !modelReady()) modelDetails.open = true;
            } else {
                enabled.checked = Boolean(settings.enabled);
            }
        },
    });
    const input = (key, type, attrs = {}) => el('input', {
        type, className: 'loresense-input', ...attrs,
        onChange: (event) => {
            const value = event.target.value.trim();
            if (type === 'number' && value !== '' && !event.target.validity.valid) return;
            updateSettings({ [key]: type === 'number' ? Number(value || attrs.placeholder) : value });
        },
    });
    const endpoint = input('endpoint', 'url', { placeholder: 'https://api.example.com/v1', spellcheck: false });
    const model = input('model', 'text', { placeholder: '模型 ID', spellcheck: false });
    const apiKey = input('apiKey', 'password', { placeholder: 'API Key', autocomplete: 'new-password' });
    const history = input('historyCount', 'number', { min: 0, placeholder: '4' });
    const timeout = input('timeoutMs', 'number', { min: 1, placeholder: '30000' });
    const prompt = el('textarea', {
        rows: 2, className: 'loresense-input', placeholder: '留空使用默认提示词',
        onChange: () => updateSettings({ prompt: prompt.value.trim() }),
    });

    const ruleList = el('div', { className: 'loresense-routing-rules' });
    const book = el('select', {
        className: 'loresense-input',
        onChange: () => { linkedNames = []; renderPicker(book.value, ''); },
    });
    const entry = el('select', {
        className: 'loresense-input',
        onChange: () => {
            linkedNames = linkedNames.filter((name) => name !== entry.value);
            renderPicker(book.value, entry.value);
        },
    });
    const entryHint = el('div', { className: 'loresense-hint' });
    const condition = el('textarea', {
        rows: 2, className: 'loresense-input', placeholder: '例如：角色正在询问这座城市的法律',
    });
    const linkedPicker = el('select', {
        className: 'loresense-input',
        onChange: () => {
            if (linkedPicker.value) linkedNames.push(linkedPicker.value);
            renderLinks();
        },
    });
    const linkedList = el('div', { className: 'loresense-btn-row' });
    const feedback = el('div', { className: 'loresense-hint loresense-routing-feedback', role: 'status' });

    const saveButton = button('保存规则', async () => {
        const text = condition.value.trim();
        if (!text) {
            feedback.textContent = '请填写条目的放行条件。';
            condition.focus();
            return;
        }
        const rule = { book: book.value, name: entry.value, condition: text, linked: [...linkedNames] };
        const rules = settings.rules || [];
        const next = editing
            ? rules.map((item) => item.book === editing.book && item.name === editing.name ? rule : item)
            : [...rules, rule];
        if (await updateSettings({ rules: next })) {
            closeRule();
            rulesDetails.open = true;
            feedback.textContent = '规则已保存。';
        }
    }, 'loresense-btn-primary');
    const refreshButton = button('刷新条目', async () => {
        refreshButton.disabled = true;
        feedback.textContent = '正在读取已加载的世界书…';
        try {
            const list = await controller.onLoadRoutingEntries?.();
            nativeEntries = (list || []).filter((item) => item.book && item.name);
            entriesLoaded = true;
            renderPicker(book.value, entry.value);
            feedback.textContent = nativeEntries.length ? '' : '请先在酒馆启用一本原生世界书，再刷新条目。';
        } catch (error) {
            feedback.textContent = `读取条目失败。${error.message}`;
        } finally {
            refreshButton.disabled = false;
        }
    });

    const routeImport = el('input', {
        type: 'file', accept: '.json,application/json', hidden: true,
        onChange: async () => {
            const file = routeImport.files?.[0];
            routeImport.value = '';
            if (!file) return;
            try {
                const data = JSON.parse((await file.text()).replace(/^\uFEFF/, ''));
                const result = await controller.onImportRouterConfig?.(data);
                if (result?.routingView) sync(result.routingView);
                closeRule(false);
                rulesDetails.open = true;
                showToast(result?.count == null ? '已导入规则路由配置' : `已导入 ${result.count} 条路由规则`);
            } catch (error) {
                feedback.textContent = `导入规则路由配置失败。${error.message}`;
            }
        },
    });

    const routeStatus = el('p', { className: 'loresense-routing-status', role: 'status' });
    const routeResult = el('div', { className: 'loresense-routing-result', role: 'status' });
    const resultTitle = el('span', { text: '本轮结果' });
    const resultDetails = makeDetails(resultTitle, [routeResult], { hidden: true });
    const sourceSelect = el('select', { className: 'loresense-input', onChange: async () => {
        if (await updateSettings({ source: sourceSelect.value })) closeRule(false);
        else sourceSelect.value = source;
    } }, [
        el('option', { value: 'legacy', text: '沿用旧版规则路由' }),
        el('option', { value: 'local', text: '使用 LoreRouter 独立配置' }),
    ]);
    const sourceField = field('配置来源', sourceSelect);
    const legacyModel = el('p', { className: 'loresense-hint' });
    const localFields = el('div', { className: 'loresense-model-fields' }, [
        field('API 地址', endpoint),
        el('div', { className: 'loresense-grid-2' }, [field('模型', model), field('API Key', apiKey)]),
        makeDetails('高级模型参数', [
            field('系统提示词', prompt),
            el('div', { className: 'loresense-grid-2' }, [field('最近助手消息数', history), field('请求超时（毫秒）', timeout)]),
        ]),
        el('div', { className: 'loresense-btn-row' }, [button('导入旧版配置文件', () => routeImport.click()), routeImport]),
    ]);
    const modelTitle = el('span', { text: '模型与配置来源' });
    const modelDetails = makeDetails(modelTitle, [sourceField, legacyModel, localFields]);
    const rulesTitle = el('span', { text: '放行规则' });
    const rulesDetails = makeDetails(rulesTitle, [ruleList], { hidden: true });
    const addButton = button('添加规则', () => openRule(null), 'loresense-btn-primary');
    const addActions = el('div', { className: 'loresense-btn-row' }, [addButton]);
    const editor = el('div', { className: 'loresense-routing-editor', hidden: true }, [
        el('div', { className: 'loresense-routing-editor-head' }, [el('strong', { text: '放行条件' }), refreshButton]),
        el('div', { className: 'loresense-grid-2' }, [field('世界书', book), field('条目', entry)]),
        entryHint,
        field('什么时候放行？', condition),
        makeDetails('关联条目（可选）', [field('选择同书条目', linkedPicker), linkedList]),
        el('div', { className: 'loresense-btn-row' }, [saveButton, button('取消', () => closeRule())]),
    ]);
    const root = el('section', { className: 'loresense-card loresense-routing-section' }, [
        el('div', { className: 'loresense-section-head' }, [
            el('h2', { className: 'loresense-section-title', text: '规则路由' }),
            el('label', { className: 'loresense-switch-wrap' }, [
                el('span', { className: 'loresense-switch-label', text: '启用规则路由' }),
                el('span', { className: 'loresense-switch' }, [enabled, el('span', { className: 'loresense-switch-track' })]),
            ]),
        ]),
        routeStatus,
        addActions,
        editor, rulesDetails, modelDetails, resultDetails, feedback,
    ]);

    function modelReady() {
        return Boolean(settings.endpoint?.trim() && settings.model?.trim());
    }

    function fillSelect(select, items, blank, selected) {
        select.replaceChildren(el('option', { value: '', text: blank }), ...items.map((item) => el('option', item)));
        select.value = items.some((item) => item.value === selected) ? selected : '';
    }

    function renderLinks() {
        const options = [...new Set(nativeEntries.filter((item) => item.book === book.value).map((item) => item.name))]
            .filter((name) => name !== entry.value && !linkedNames.includes(name));
        fillSelect(linkedPicker, options.map((name) => ({ value: name, text: name })), '添加关联条目', '');
        linkedPicker.disabled = !entry.value || options.length === 0;
        linkedList.replaceChildren(...linkedNames.map((name) => {
            const chip = button(`${name} ×`, () => {
                linkedNames = linkedNames.filter((item) => item !== name);
                renderLinks();
            }, 'loresense-btn-xs');
            chip.setAttribute('aria-label', `移除关联条目 ${name}`);
            return chip;
        }));
    }

    function renderPicker(bookName, entryName) {
        const books = [...new Set(nativeEntries.map((item) => item.book))];
        if (editing && !books.includes(editing.book)) books.push(editing.book);
        if (!bookName && books.length === 1) bookName = books[0];
        fillSelect(book, books.map((name) => ({ value: name, text: name })), '选择世界书', bookName);
        book.disabled = Boolean(editing) || books.length === 0;
        const entries = new Map();
        for (const item of nativeEntries) {
            if (item.book !== book.value) continue;
            if (!editing && settings.rules?.some((rule) => rule.book === item.book && rule.name === item.name)) continue;
            entries.set(item.name, item);
        }
        const options = [...entries.values()].map((item) => ({
            value: item.name, text: `${item.name}${item.disabled ? '（已停用）' : item.constant ? '（蓝灯）' : ''}`,
        }));
        if (editing && !entries.has(editing.name)) options.push({ value: editing.name, text: `${editing.name}（当前未加载）` });
        fillSelect(entry, options, '选择条目', entryName);
        entry.disabled = Boolean(editing) || options.length === 0;
        saveButton.disabled = !entry.value;
        const item = entries.get(entry.value);
        entryHint.textContent = item?.disabled
            ? '此条目在世界书中已停用。启用后才能由规则路由激活。'
            : '';
        renderLinks();
    }

    function openRule(rule) {
        editing = rule;
        linkedNames = [...(rule?.linked || [])];
        condition.value = rule?.condition || '';
        editor.hidden = false;
        addActions.hidden = true;
        feedback.textContent = '';
        renderPicker(rule?.book || book.value, rule?.name || '');
        if (!entriesLoaded && !refreshButton.disabled) refreshButton.click();
        if (rule) condition.focus();
        else if (!book.disabled) book.focus();
        else editor.querySelector('button').focus();
    }

    function closeRule(focus = true) {
        if (editor.hidden) return;
        editor.hidden = true;
        editing = null;
        addActions.hidden = source === 'legacy';
        if (focus && !addActions.hidden) addButton.focus();
    }

    async function updateSettings(patch) {
        try {
            const next = await controller.onUpdateRouting?.(patch);
            sync(next ?? { settings: { ...settings, ...patch }, source, hasLegacyConfig });
            return true;
        } catch (error) {
            feedback.textContent = `保存路由设置失败。${error.message}`;
            return false;
        }
    }

    function renderRules() {
        const rules = settings.rules || [];
        ruleList.replaceChildren(...rules.map((rule) => el('div', { className: 'loresense-routing-rule' }, [
            el('div', { className: 'loresense-routing-rule-text' }, [
                el('strong', { text: rule.name }),
                el('div', { className: 'loresense-hint', text: rule.book }),
                el('div', { text: rule.condition }),
                rule.linked?.length ? el('div', { className: 'loresense-hint', text: `关联：${rule.linked.join('、')}` }) : null,
            ]),
            source === 'legacy' ? null : el('div', { className: 'loresense-btn-row' }, [
                button('编辑', () => openRule(rule), 'loresense-btn-xs'),
                button('移除', async () => {
                    const matches = (item) => item.book === rule.book && item.name === rule.name;
                    if (await updateSettings({ rules: rules.filter((item) => !matches(item)) }) && editing && matches(editing)) closeRule();
                }, 'loresense-btn-xs loresense-btn-danger'),
            ]),
        ])));
        rulesDetails.hidden = rules.length === 0;
        rulesTitle.textContent = `查看放行规则（${rules.length} 条）`;
    }

    function sync(view = {}) {
        settings = view.settings || {};
        source = view.source || 'local';
        hasLegacyConfig = Boolean(view.hasLegacyConfig);
        const legacy = source === 'legacy';
        const count = settings.rules?.length || 0;
        enabled.checked = Boolean(settings.enabled);
        sourceSelect.value = source;
        sourceField.hidden = !hasLegacyConfig;
        legacyModel.hidden = !legacy;
        localFields.hidden = legacy;
        if (legacy) closeRule(false);
        addActions.hidden = legacy || !editor.hidden;
        legacyModel.textContent = modelReady()
            ? `使用旧版模型 ${settings.model}。可在旧版规则路由中修改。`
            : '旧版配置缺少 API 地址或模型。可在旧版补齐，或切换为独立配置。';
        modelTitle.textContent = legacy ? '配置来源' : (hasLegacyConfig ? '模型与配置来源' : '模型设置');
        if (legacy) routeStatus.textContent = `已读取旧版配置 · ${count} 条规则${modelReady() ? '' : ' · 待配置模型'}`;
        else if (!modelReady()) routeStatus.textContent = '填写模型后即可用条件放行世界书条目。';
        else routeStatus.textContent = count ? `${count} 条放行规则` : '选择一个世界书条目，给它添加放行条件。';
        for (const [control, key] of [[endpoint, 'endpoint'], [model, 'model'], [apiKey, 'apiKey'], [history, 'historyCount'], [timeout, 'timeoutMs'], [prompt, 'prompt']]) {
            if (document.activeElement !== control) control.value = settings[key] ?? '';
        }
        renderRules();
        if (!editor.hidden) renderPicker(book.value, entry.value);
    }

    function syncRoutingResult(result) {
        resultDetails.hidden = !result;
        if (!result) return;
        if (result.error || ![result.allowed, result.kept, result.linked, result.hidden].some(Array.isArray)) {
            resultTitle.textContent = result.error ? '本轮结果 · 路由失败' : (result.reason || '本轮结果');
            if (result.error) resultDetails.open = true;
            routeResult.replaceChildren(el('div', {
                className: result?.error ? 'loresense-toast' : 'loresense-hint',
                dataset: result?.error ? { tone: 'error' } : {},
                text: result?.error ? `路由失败。${result.error.message || result.error}` : result?.reason || '发送对话后显示结果。',
            }), ...(result?.error && result.reason ? [el('div', { className: 'loresense-hint', text: result.reason })] : []));
            return;
        }
        const groups = [['放行', result.allowed || result.kept], ['关联', result.linked], ['隐藏', result.hidden]];
        resultTitle.textContent = `本轮结果 · ${groups.map(([label, items]) => `${label} ${items?.length || 0}`).join(' / ')}`;
        routeResult.replaceChildren(...groups.map(([label, items]) => {
            const names = (items || []).map((item) => typeof item === 'string' ? item : item.book ? `${item.book} / ${item.name}` : item.name);
            return el('div', { className: 'loresense-hint', text: `${label} ${names.length} 条${names.length ? `：${names.join('、')}` : ''}` });
        }));
    }

    sync();
    syncRoutingResult(null);
    return { root, sync, syncRoutingResult };
}

/** Mount the full LoreRouter settings and sandbox panel. */
export function mountLoreSensePanel(container, controller) {
    const root = el('div', { className: 'loresense-root' });
    const panel = el('div', { className: 'loresense-panel loresense-settings-pane' });
    root.appendChild(panel);
    container.replaceChildren(root);

    let toastTimer = null;
    const toastBox = el('div', { className: 'loresense-toast', hidden: true });
    function showToast(msg, tone = 'info') {
        if (toastTimer) clearTimeout(toastTimer);
        toastBox.textContent = msg;
        toastBox.dataset.tone = tone;
        toastBox.hidden = false;
        toastTimer = setTimeout(() => { toastBox.hidden = true; }, 3500);
    }

    const semanticTitle = el('span', { text: '语义检索' });
    const enabledInput = el('input', { type: 'checkbox' });
    const semanticSwitch = el('label', { className: 'loresense-switch-wrap' }, [
        el('span', { className: 'loresense-switch-label', text: '启用语义检索' }),
        el('span', { className: 'loresense-switch' }, [enabledInput, el('span', { className: 'loresense-switch-track' })]),
    ]);

    // 2. Managed Worldbooks Selector + Dropzone
    const bookListEl = el('div', { className: 'loresense-book-list' });
    const fileInput = el('input', { type: 'file', accept: '.json,application/json', hidden: true });
    const dropzone = el('div', { className: 'loresense-dropzone' }, [
        el('span', { className: 'loresense-dropzone-text', text: '拖入 ST worldbook.json 或 V2 角色卡' }),
        el('div', { className: 'loresense-btn-row' }, [
            el('button', { type: 'button', className: 'loresense-btn', text: '导入 JSON', onClick: () => fileInput.click() }),
            el('button', {
                type: 'button',
                className: 'loresense-btn',
                text: '加载演示世界书',
                onClick: async () => {
                    try {
                        await controller.onLoadDemoBook?.();
                        showToast('已加载「雾港编年史」12 条演示世界书');
                    } catch (e) {
                        showToast(`加载演示失败: ${e.message}`, 'error');
                    }
                },
            }),
        ]),
        fileInput,
    ]);

    const handleFiles = async (files) => {
        for (const f of Array.from(files || [])) {
            try {
                const text = await f.text();
                await controller.onImportBookJson?.(text, f.name.replace(/\.json$/i, ''));
                showToast(`已导入世界书：${f.name}`);
            } catch (e) {
                showToast(`导入失败: ${e.message}`, 'error');
            }
        }
    };
    fileInput.addEventListener('change', (e) => { handleFiles(e.target.files); fileInput.value = ''; });
    dropzone.addEventListener('dragover', (e) => { e.preventDefault(); dropzone.classList.add('loresense-dragover'); });
    dropzone.addEventListener('dragleave', () => dropzone.classList.remove('loresense-dragover'));
    dropzone.addEventListener('drop', (e) => {
        e.preventDefault();
        dropzone.classList.remove('loresense-dragover');
        handleFiles(e.dataTransfer?.files);
    });

    const booksCard = el('div', { className: 'loresense-card' }, [
        el('div', { className: 'loresense-section-head' }, [
            el('span', { className: 'loresense-section-title', text: '托管的世界书' }),
            el('span', { className: 'loresense-hint', text: '勾选要做语义检索的世界书' }),
        ]),
        bookListEl,
        dropzone,
    ]);

    // 3. Drive Mode Segmented Selector + Optional 1-shot LLM Intent Toggle
    const modeButtons = new Map();
    const segmented = el('div', { className: 'loresense-segmented' }, DRIVE_MODES.map((m) => {
        const btn = el('button', {
            type: 'button',
            className: 'loresense-seg-btn',
            'aria-pressed': 'false',
            text: m.label,
            onClick: () => controller.onUpdateConfig?.({ mode: m.value }),
        });
        modeButtons.set(m.value, btn);
        return btn;
    }));

    const intentRewriteInput = el('input', { type: 'checkbox' });
    const modeCard = el('div', { className: 'loresense-card' }, [
        el('div', { className: 'loresense-section-head' }, [
            el('span', { className: 'loresense-section-title', text: '驱动模式' }),
        ]),
        segmented,
        el('label', { className: 'loresense-switch-wrap' }, [
            el('span', { className: 'loresense-switch' }, [
                intentRewriteInput,
                el('span', { className: 'loresense-switch-track' }),
            ]),
            el('span', { className: 'loresense-switch-label', text: '开启 1-shot 轻量 LLM 意图拆解（吃透潜台词与隐喻）' }),
        ]),
    ]);

    // 4. Safety Char Ceiling Pills (never hard-pinches context)
    const capButtons = new Map();
    const capPills = el('div', { className: 'loresense-pills' }, CHAR_CAP_TIERS.map((tier) => {
        const btn = el('button', {
            type: 'button',
            className: 'loresense-pill-btn',
            'aria-pressed': 'false',
            text: tier.label,
            onClick: () => controller.onUpdateConfig?.({ maxTotalChars: tier.value }),
        });
        capButtons.set(tier.value, btn);
        return btn;
    }));

    const budgetCard = el('div', { className: 'loresense-card' }, [
        el('div', { className: 'loresense-section-head' }, [
            el('span', { className: 'loresense-section-title', text: '安全字数天花板' }),
            el('span', { className: 'loresense-hint', text: '按整条计入，超出预算的条目跳过' }),
        ]),
        capPills,
    ]);

    // Built-in 1-sentence Live Sandbox Tester
    const testInput = el('input', {
        type: 'text',
        className: 'loresense-input',
        placeholder: '试跑一句不含关键词的话，如：她攥紧发凉的左手腕，隐约觉得契约在收紧…',
    });
    const testOutput = el('div', { className: 'loresense-test-output' });
    const testBtn = el('button', { type: 'submit', className: 'loresense-btn loresense-btn-primary', text: '试跑' });
    const testForm = el('form', {
        className: 'loresense-test-form',
        onSubmit: async (e) => {
            e.preventDefault();
            const q = testInput.value.trim();
            if (!q) return;
            testBtn.disabled = true;
            try {
                const res = await controller.onRunSandboxTest?.(q);
                if (res) {
                    const cards = (res.selected || []).map((h) => renderHitCard(h, { mutedIds: new Set() }));
                    testOutput.replaceChildren(
                        el('div', { className: 'loresense-hint', text: `试跑结果：命中 ${cards.length} 条 · ${fmtSec(res.tookMs)} · ${ENGINE_LABELS[res.modeUsed] || res.modeUsed}` }),
                        ...(cards.length ? cards : [el('div', { className: 'loresense-drawer-empty', text: '未命中任何绿灯条目' })])
                    );
                }
            } catch (err) {
                showToast(`试跑失败: ${err.message}`, 'error');
            } finally {
                testBtn.disabled = false;
            }
        },
    }, [testInput, testBtn]);

    const sandboxCard = el('div', { className: 'loresense-card' }, [
        el('div', { className: 'loresense-section-head' }, [
            el('span', { className: 'loresense-section-title', text: '实时试跑沙盒' }),
        ]),
        testForm,
        testOutput,
    ]);

    // Collapsible Advanced Settings Drawer
    const makeField = (labelText, inputType, placeholder, key, isNum = false) => {
        const input = el('input', {
            type: inputType,
            className: 'loresense-input',
            placeholder,
            onChange: () => {
                const raw = input.value.trim();
                if (isNum) {
                    if (raw === '') {
                        controller.onUpdateConfig?.({ [key]: undefined });
                        return;
                    }
                    const n = Number(raw);
                    if (!Number.isFinite(n)) return;
                    controller.onUpdateConfig?.({ [key]: n });
                } else {
                    controller.onUpdateConfig?.({ [key]: raw });
                }
            },
        });
        return { wrap: el('div', { className: 'loresense-field' }, [el('label', { text: labelText }), input]), input };
    };

    const fRerankBase = makeField('Rerank Base URL', 'text', 'https://api.siliconflow.cn/v1', 'rerankBase');
    const fRerankKey = makeField('Rerank API Key', 'password', 'sk-...', 'rerankKey');
    const fRerankModel = makeField('Rerank Model', 'text', 'BAAI/bge-reranker-v2-m3', 'rerankModel');

    const fDecBase = makeField('Decision Base URL', 'text', '留空默认 Gemini / 填 SystemOne 地址', 'decisionBase');
    const fDecKeyInput = el('textarea', {
        rows: 2,
        className: 'loresense-input',
        placeholder: '支持多 Key（换行或逗号分隔）自动轮询与 429 切换',
        onChange: () => controller.onUpdateConfig?.({ decisionKey: fDecKeyInput.value.trim() }),
    });
    const fDecKey = {
        wrap: el('div', { className: 'loresense-field' }, [el('label', { text: 'Decision API Key(s)' }), fDecKeyInput]),
        input: fDecKeyInput,
    };
    const fDecModel = makeField('Decision Model', 'text', 'gemini-decision-1 或 subq-snap-1.2', 'decisionModel');

    const fLlmBase = makeField('意图拆解 LLM Base URL', 'text', 'https://api.openai.com/v1', 'llmBase');
    const fLlmKey = makeField('意图拆解 LLM Key', 'password', 'sk-...', 'llmKey');
    const fLlmModel = makeField('意图拆解 LLM Model', 'text', '留空或填模型名', 'llmModel');
    const fMaxTokens = makeField('max_tokens（留空沿用原生上限）', 'number', '留空默认不传', 'maxTokens');
    const fTemperature = makeField('temperature（留空沿用模型默认）', 'number', '留空默认不传', 'temperature');
    fTemperature.input.step = '0.1';
    const fReasoning = makeField('reasoning_effort（可选）', 'text', '留空默认 / low / medium / high', 'reasoningEffort');

    const makeLimitField = (labelText, placeholder, limitKey) => {
        const input = el('input', {
            type: 'number',
            min: '0',
            className: 'loresense-input',
            placeholder,
            onChange: () => {
                const raw = input.value.trim();
                const cur = { ...(lastConfig?.retrievalLimits || {}) };
                if (raw === '') {
                    delete cur[limitKey];
                } else {
                    const n = Number(raw);
                    if (!Number.isFinite(n) || n < 0) return;
                    cur[limitKey] = Math.floor(n);
                }
                controller.onUpdateConfig?.({ retrievalLimits: cur });
            },
        });
        return { wrap: el('div', { className: 'loresense-field' }, [el('label', { text: labelText }), input]), input };
    };
    let lastConfig = {};
    const fScanCardMax = makeLimitField('扫描摘要字数上限（默认 2000，0=不限）', '2000', 'scanCardMaxChars');
    const fHybridCap = makeLimitField('Hybrid 送 Decision 上限（默认 40，0=不限）', '40', 'hybridDecisionCap');

    const fDepth = makeField('注入深度 @D（保 Prompt Cache）', 'number', '3', 'depth', true);
    const fTimeout = makeField('超时熔断 (ms)', 'number', '2500', 'timeoutMs', true);
    const fVibe = makeField('防出戏阈值 (vibe)', 'number', '0.25', 'vibeFloor', true);
    fVibe.input.step = '0.05';
    fVibe.input.min = '0';
    fVibe.input.max = '1';

    const snapImportInput = el('input', { type: 'file', accept: '.json', hidden: true });
    snapImportInput.addEventListener('change', async (e) => {
        const f = e.target.files?.[0];
        if (!f) return;
        try {
            const res = await controller.onImportSnapshot?.(await f.text());
            showToast(`已恢复快照：${res?.importedBooks ?? 0} 本世界书`);
        } catch (err) {
            showToast(`恢复失败: ${err.message}`, 'error');
        }
        snapImportInput.value = '';
    });

    const advancedDetails = el('details', { className: 'loresense-details' }, [
        el('summary', { className: 'loresense-details-summary' }, [
            el('span', { text: '语义模型与备份' }),
            el('span', { className: 'loresense-details-chevron', text: '▸' }),
        ]),
        el('div', { className: 'loresense-details-body' }, [
            el('div', { className: 'loresense-field-group' }, [
                el('div', { className: 'loresense-field-group-title', text: 'Rerank 语义宽扫 API' }),
                fRerankBase.wrap,
                el('div', { className: 'loresense-grid-2' }, [fRerankKey.wrap, fRerankModel.wrap]),
            ]),
            el('div', { className: 'loresense-field-group' }, [
                el('div', { className: 'loresense-field-group-title', text: 'Decision 多维门控 API' }),
                fDecBase.wrap,
                el('div', { className: 'loresense-grid-2' }, [fDecKey.wrap, fDecModel.wrap]),
            ]),
            el('div', { className: 'loresense-field-group' }, [
                el('div', { className: 'loresense-field-group-title', text: '1-Shot 意图拆解轻量 LLM（可选）' }),
                fLlmBase.wrap,
                el('div', { className: 'loresense-grid-2' }, [fLlmKey.wrap, fLlmModel.wrap]),
                el('div', { className: 'loresense-grid-3' }, [fMaxTokens.wrap, fTemperature.wrap, fReasoning.wrap]),
            ]),
            el('div', { className: 'loresense-field-group' }, [
                el('div', { className: 'loresense-field-group-title', text: '注入与工程护栏（填 0 表示不限制，原样透传）' }),
                el('div', { className: 'loresense-grid-3' }, [fDepth.wrap, fTimeout.wrap, fVibe.wrap]),
                el('div', { className: 'loresense-grid-2' }, [fScanCardMax.wrap, fHybridCap.wrap]),
                el('div', { className: 'loresense-hint', text: '默认 Depth 3 注入在对话尾部附近，避免污染 System Prompt 头部导致主模型 Prompt Cache 失效。' }),
            ]),
            el('div', { className: 'loresense-btn-row' }, [
                el('button', {
                    type: 'button',
                    className: 'loresense-btn',
                    text: '导出配置与书库快照',
                    onClick: async () => {
                        try {
                            await controller.onExportSnapshot?.();
                            showToast('已导出快照 JSON');
                        } catch (err) {
                            showToast(`导出失败: ${err.message}`, 'error');
                        }
                    },
                }),
                el('button', {
                    type: 'button',
                    className: 'loresense-btn',
                    text: '导入快照',
                    onClick: () => snapImportInput.click(),
                }),
                snapImportInput,
            ]),
        ]),
    ]);

    enabledInput.addEventListener('change', () => controller.onUpdateConfig?.({ enabled: enabledInput.checked }));
    intentRewriteInput.addEventListener('change', () => controller.onUpdateConfig?.({ llmIntentRewrite: intentRewriteInput.checked }));

    const routingSection = mountRoutingSection(controller, showToast);
    const guide = makeDetails('使用说明', [
        el('p', {}, [el('strong', { text: '以前配过规则路由' }), '　看到「已读取旧版配置」就能沿用原来的规则和模型。停用旧版扩展，打开这里的「启用规则路由」。']),
        el('p', {}, [el('strong', { text: '第一次配规则' }), '　在「规则路由」填好模型，再点「添加规则」。比如给地图加上「角色正在问路」这个条件。发一条对话，到「本轮结果」看地图有没有放行。']),
        el('p', {}, [el('strong', { text: '按聊天内容挑设定' }), '　展开「语义检索」勾选世界书。默认用本地模式，选书就能用。']),
    ], { open: true, className: 'loresense-details loresense-quick-guide' });
    const semanticSection = makeDetails(semanticTitle, [
        semanticSwitch, booksCard,
        makeDetails('检索参数与试跑', [modeCard, budgetCard, sandboxCard]),
        advancedDetails,
    ]);
    const versionNotes = makeDetails(el('span', { text: '版本更新说明' }), [
        el('strong', { text: 'v0.1.1' }),
        el('ul', { className: 'loresense-release-notes' }, [
            el('li', { text: '新增使用说明，简化路由设置，编辑规则时才展开表单。' }),
            el('li', { text: '读取同一酒馆中保存的旧版规则配置，可切换到独立配置。' }),
            el('li', { text: '菜单精简器可以识别 LoreRouter 的扩展入口。' }),
        ]),
        el('strong', { text: 'v0.1.0' }),
        el('ul', { className: 'loresense-release-notes' }, [
            el('li', { text: '在同一扩展内使用语义世界书与规则路由，可导入旧版规则路由配置。' }),
            el('li', { text: '放行的绿灯条目跳过关键词匹配，路由和语义检索共同避免重复注入。' }),
        ]),
    ]);
    panel.append(guide, toastBox, routingSection.root, semanticSection, versionNotes);

    function sync(state = {}) {
        const cfg = state.config || {};
        lastConfig = cfg;
        routingSection.sync(state.routingView ?? { settings: cfg.routing });
        enabledInput.checked = Boolean(cfg.enabled);
        intentRewriteInput.checked = Boolean(cfg.llmIntentRewrite);

        const engKey = detectEngineKey(cfg);
        semanticTitle.textContent = `语义检索 · ${ENGINE_LABELS[engKey] || engKey}`;

        const modeVal = cfg.mode || 'auto';
        for (const [v, btn] of modeButtons.entries()) {
            btn.setAttribute('aria-pressed', String(v === modeVal));
        }
        const capVal = Number(cfg.maxTotalChars ?? 16000);
        for (const [v, btn] of capButtons.entries()) {
            btn.setAttribute('aria-pressed', String(v === capVal));
        }

        fRerankBase.input.value = cfg.rerankBase || '';
        fRerankKey.input.value = cfg.rerankKey || '';
        fRerankModel.input.value = cfg.rerankModel || '';
        fDecBase.input.value = cfg.decisionBase || '';
        fDecKey.input.value = cfg.decisionKey || '';
        fDecModel.input.value = cfg.decisionModel || '';
        fLlmBase.input.value = cfg.llmBase || '';
        fLlmKey.input.value = cfg.llmKey || '';
        fLlmModel.input.value = cfg.llmModel || '';
        fMaxTokens.input.value = cfg.maxTokens ?? '';
        fTemperature.input.value = cfg.temperature ?? '';
        fReasoning.input.value = cfg.reasoningEffort ?? '';
        const lim = cfg.retrievalLimits && typeof cfg.retrievalLimits === 'object' ? cfg.retrievalLimits : {};
        fScanCardMax.input.value = lim.scanCardMaxChars ?? '';
        fHybridCap.input.value = lim.hybridDecisionCap ?? '';
        fDepth.input.value = String(cfg.depth ?? 3);
        fTimeout.input.value = String(cfg.timeoutMs ?? 2500);
        fVibe.input.value = String(cfg.vibeFloor ?? 0.25);

        // Render worldbook chips
        const books = Array.isArray(state.books) ? state.books : [];
        const enabledIds = new Set(Array.isArray(cfg.enabledBookIds) ? cfg.enabledBookIds : []);
        if (books.length === 0) {
            bookListEl.replaceChildren(el('div', { className: 'loresense-hint', text: '尚未检测到世界书，可点击下方加载演示世界书或拖入 JSON。' }));
        } else {
            bookListEl.replaceChildren(...books.map((b) => {
                const active = enabledIds.has(b.bookId);
                const cb = el('input', {
                    type: 'checkbox',
                    checked: active,
                    onChange: () => controller.onToggleBook?.(b.bookId, cb.checked),
                });
                return el('label', { className: 'loresense-book-chip', dataset: { active: String(active) } }, [
                    cb,
                    el('span', { className: 'loresense-book-name', text: b.bookName || b.bookId }),
                    el('span', { className: 'loresense-book-tag', text: b.source === 'st' ? `ST · ${b.count}条` : `${b.count}条` }),
                    b.source !== 'st'
                        ? el('button', {
                            type: 'button',
                            className: 'loresense-book-del',
                            title: '删除本地导入世界书',
                            text: '×',
                            onClick: (e) => {
                                e.preventDefault();
                                e.stopPropagation();
                                controller.onDeleteBook?.(b.bookId);
                            },
                        })
                        : null,
                ]);
            }));
        }
    }

    return { root, sync, showToast, syncRoutingSettings: routingSection.sync, syncRoutingResult: routingSection.syncRoutingResult };
}
