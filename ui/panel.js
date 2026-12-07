import { mountRoutingSection } from './routing_panel.js';
import { mountSemanticSection } from './semantic_panel.js';
import { mountUsageGuide } from './usage.js';

const TABS = [
    { id: 'rules', title: '规则路由' },
    { id: 'semantic', title: '语义检索' },
    { id: 'record', title: '本轮记录' },
    { id: 'guide', title: '使用说明' },
];

function entryPosition(entry) {
    const labels = ['角色设定前', '角色设定后', '作者注释前', '作者注释后', '', '示例对话前', '示例对话后', 'Outlet'];
    if (!entry) return '';
    if (entry.position === 4) {
        const roles = ['系统', '用户', '助手'];
        return `聊天深度 ${entry.depth} · ${roles[entry.stPassthrough?.role] || roles[0]}`;
    }
    if (entry.position === 7 && entry.stPassthrough?.outletName) return `Outlet · ${entry.stPassthrough.outletName}`;
    return labels[entry.position] || '';
}

function el(tag, attrs = {}, children = []) {
    const node = document.createElement(tag);
    for (const [key, val] of Object.entries(attrs)) {
        if (val === undefined || val === null || val === false) continue;
        if (key === 'className') node.className = String(val);
        else if (key === 'text') node.textContent = String(val);
        else if (key.startsWith('on') && typeof val === 'function') node.addEventListener(key.slice(2).toLowerCase(), val);
        else if (key in node && key !== 'list' && key !== 'type') node[key] = val;
        else node.setAttribute(key, val === true ? '' : String(val));
    }
    for (const child of Array.isArray(children) ? children : [children]) {
        if (child !== null && child !== undefined && child !== false) node.appendChild(typeof child === 'string' ? document.createTextNode(child) : child);
    }
    return node;
}

function button(text, onClick, extra = '') {
    return el('button', { type: 'button', className: `lr-button${extra ? ` ${extra}` : ''}`, text, onClick });
}

function field(title, input) {
    return el('label', { className: 'lr-field' }, [el('span', { text: title }), input]);
}

function toggle(title, onChange, { textVisible = true } = {}) {
    const input = el('input', { type: 'checkbox', 'aria-label': title, onChange: () => onChange(input.checked) });
    const root = el('label', { className: 'lr-toggle' }, [
        textVisible ? el('span', { text: title }) : null,
        input, el('span', { className: 'lr-switch', 'aria-hidden': 'true' }),
    ]);
    return { root, input };
}

function disclosure(title, children, { end = null, open = false } = {}) {
    return el('details', { className: 'lr-disclosure', open }, [
        el('summary', {}, [el('span', { text: title }), end]),
        el('div', { className: 'lr-disclosure-body' }, children),
    ]);
}

function mountRecordSection(controller, showToast) {
    let routing = null;
    let semantic = null;
    const content = el('div', { className: 'lr-record-content' });
    const root = el('div', { className: 'lr-record' }, [
        el('div', { className: 'lr-page-heading' }, [el('h2', { text: '本轮记录' }), el('span', { className: 'lr-muted', text: '最近一次生成' })]),
        content,
    ]);

    function resultRow(item, label, { neutral = false } = {}) {
        const title = typeof item === 'string' ? item : (item.title || item.name || item.entry?.title || item.id);
        const position = typeof item === 'string' ? '' : entryPosition(item.entry);
        const reason = typeof item === 'string' ? '' : [position, item.reason || item.book].filter(Boolean).join(' · ');
        return el('div', { className: 'lr-row' }, [
            el('div', { className: 'lr-row-body' }, [el('strong', { text: title }), reason ? el('p', { className: 'lr-muted', text: reason }) : null]),
            el('span', { className: `lr-pill${neutral ? ' lr-pill-neutral' : ''}`, text: label }),
        ]);
    }

    function render() {
        if (!routing && !semantic) {
            content.replaceChildren(el('p', { className: 'lr-empty', text: '发送一条对话后，在这里看规则放行和检索命中。' }));
            return;
        }
        const kept = routing?.kept || routing?.allowed || [];
        const linked = routing?.linked || [];
        const hidden = routing?.hidden || [];
        const matches = semantic?.selected || [];
        const muted = new Set(semantic?.mutedIds || []);
        const routeMessage = typeof routing?.error === 'string' ? routing.error : (routing?.error?.message || routing?.reason || '');
        const semanticMessage = typeof semantic?.error === 'string' ? semantic.error : (semantic?.error?.message || semantic?.reason || '');
        const hits = matches.map((hit) => {
            const row = resultRow(hit, muted.has(hit.id) ? '已屏蔽' : '命中');
            if (hit.id && typeof controller.onToggleMute === 'function') {
                const action = button(muted.has(hit.id) ? '恢复' : '屏蔽', async () => {
                    action.disabled = true;
                    try {
                        await controller.onToggleMute(hit.id, !muted.has(hit.id));
                    } catch (error) {
                        showToast(error.message, 'error');
                    } finally {
                        action.disabled = false;
                    }
                }, 'lr-button-quiet');
                action.setAttribute('aria-label', `${action.textContent} ${hit.title || hit.id}`);
                row.append(action);
            }
            return row;
        });
        content.replaceChildren(
            el('p', { className: 'lr-record-summary', text: `路由放行 ${kept.length} 条、关联 ${linked.length} 条。语义检索命中 ${matches.length} 条。` }),
            el('section', { className: 'lr-section' }, [
                el('h3', { text: '规则路由' }),
                routeMessage ? el('p', { className: 'lr-muted', text: routeMessage }) : null,
                routing?.error && routing.reason && routeMessage !== routing.reason ? el('p', { className: 'lr-muted', text: routing.reason }) : null,
                ...kept.map((item) => resultRow(item, '放行')),
                ...linked.map((item) => resultRow(item, '关联')),
                hidden.length ? disclosure(`隐藏 ${hidden.length} 条`, hidden.map((item) => resultRow(item, '隐藏', { neutral: true }))) : null,
            ]),
            el('section', { className: 'lr-section' }, [el('h3', { text: '语义检索' }), semanticMessage ? el('p', { className: 'lr-muted', text: semanticMessage }) : null, ...hits]),
        );
    }

    render();
    return {
        root,
        syncRoutingResult(result) { routing = result; render(); },
        syncSemanticResult(result) { semantic = result; render(); },
    };
}

export function mountLoreSensePanel(container, controller) {
    let toastTimer;
    let activeTab = 'rules';
    const notice = el('div', { className: 'lr-toast', hidden: true, role: 'status' });
    const showToast = (message, tone = 'info') => {
        clearTimeout(toastTimer);
        notice.textContent = message || '操作失败，请重试。';
        notice.dataset.tone = tone;
        notice.hidden = false;
        toastTimer = setTimeout(() => { notice.hidden = true; }, 3500);
    };
    const ui = { el, button, field, disclosure, toggle, showToast };
    const routing = mountRoutingSection(controller, ui);
    const semantic = mountSemanticSection(controller, ui);
    const record = mountRecordSection(controller, showToast);
    const notes = disclosure('版本更新说明', [
        el('h3', { text: 'v0.1.4' }),
        el('ul', {}, [
            el('li', { text: '语义检索新增可选的「向量检索」和「向量 + 重排」，支持硅基流动等 OpenAI 兼容向量接口。' }),
            el('li', { text: '移除 Rerank 的聊天模型打分；毛玻璃主题下的面板不会透出后面的文字。' }),
            el('li', { text: 'Rerank 新增「讯飞星辰重排」，兼容 v2、旧 v1 和完整重排地址。' }),
            el('li', { text: '语义检索只读取当前聊天生效的世界书；未绑定条目不参与评分，也不会被补入原生扫描。' }),
            el('li', { text: '扩展界面、管理扩展和魔法棒统一显示 LoreRouter语义世界书。' }),
        ]),
        el('h3', { text: 'v0.1.3' }),
        el('ul', {}, [
            el('li', { text: '直接打开 LoreRouter 主面板。点面板外或面板右上角即可关闭。' }),
            el('li', { text: 'Decision 情境判断改用单个 API Key。旧配置里填了多个 Key 时，升级后沿用第一个。' }),
            el('li', { text: '规则路由、Rerank、Decision 和意图拆解都可使用 OpenAI 兼容聊天接口。' }),
        ]),
    ]);
    const guide = el('div', { className: 'lr-guide' }, [mountUsageGuide(el), notes]);
    const content = { rules: routing.root, semantic: semantic.root, record: record.root, guide };
    const buttons = new Map();
    const pages = new Map();
    const tabs = el('nav', { className: 'lr-tabs', role: 'tablist', 'aria-label': 'LoreRouter 页面' }, TABS.map(({ id, title }) => {
        const tab = el('button', {
            id: `lorerouter-tab-${id}`, type: 'button', role: 'tab', text: title, 'aria-controls': `lorerouter-view-${id}`,
            onClick: () => activate(id), onKeyDown: (event) => moveTab(event, id),
        });
        buttons.set(id, tab);
        return tab;
    }));
    const header = el('header', { className: 'lr-header' }, [
        el('div', { className: 'lr-brand' }, [el('span', { className: 'lr-brand-icon', 'aria-hidden': 'true' }), el('div', {}, [
            el('h1', { text: 'LoreRouter语义世界书' }),
        ])]),
        el('div', { className: 'lr-actions' }, [
            button('v0.1.4', () => {
                activate('guide');
                notes.open = true;
                notes.querySelector('summary').focus();
                notes.scrollIntoView({ block: 'nearest' });
            }, 'lr-button-quiet'),
            typeof controller.onClose === 'function' ? el('button', { type: 'button', className: 'lr-button lr-close', text: '×', 'aria-label': '关闭 LoreRouter', onClick: controller.onClose }) : null,
        ]),
    ]);
    const root = container.tagName === 'DIALOG' ? container : el('div');
    root.classList.add('loresense-root', 'lr-workspace');
    root.replaceChildren(header, tabs, ...TABS.map(({ id }) => {
        const page = el('section', { id: `lorerouter-view-${id}`, className: 'lr-page', role: 'tabpanel', 'aria-labelledby': `lorerouter-tab-${id}` }, [content[id]]);
        pages.set(id, page);
        return page;
    }), notice);
    if (root !== container) container.replaceChildren(root);
    guide.addEventListener('click', (event) => {
        const target = event.target.closest?.('[data-visit]');
        if (!target || !pages.has(target.dataset.visit)) return;
        event.preventDefault();
        activate(target.dataset.visit);
        buttons.get(target.dataset.visit).focus();
    });

    function activate(id = activeTab, { refresh = false } = {}) {
        if (!pages.has(id)) id = 'rules';
        activeTab = id;
        for (const [key, tab] of buttons) {
            const selected = key === activeTab;
            tab.tabIndex = selected ? 0 : -1;
            tab.setAttribute('aria-selected', String(selected));
            pages.get(key).hidden = !selected;
        }
        if (id === 'rules') return routing.activate({ refresh });
    }

    function moveTab(event, id) {
        const index = TABS.findIndex((item) => item.id === id);
        const target = { ArrowLeft: (index + TABS.length - 1) % TABS.length, ArrowRight: (index + 1) % TABS.length, Home: 0, End: TABS.length - 1 }[event.key];
        if (target === undefined) return;
        event.preventDefault();
        const nextId = TABS[target].id;
        activate(nextId);
        buttons.get(nextId).focus();
    }

    for (const [key, tab] of buttons) {
        tab.tabIndex = key === activeTab ? 0 : -1;
        tab.setAttribute('aria-selected', String(key === activeTab));
        pages.get(key).hidden = key !== activeTab;
    }

    function sync(state = {}) {
        if (state.routingView || state.config?.routing) routing.sync(state.routingView || { settings: state.config.routing });
        semantic.sync(state);
    }

    return { root, sync, activate, showToast, syncRoutingSettings: routing.sync, syncRoutingResult: record.syncRoutingResult, syncSemanticResult: record.syncSemanticResult };
}
