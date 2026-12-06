const PAGE_SIZE = 24;

function keyFor({ book, name }) {
    return JSON.stringify([book, name]);
}

function words(value) {
    return String(value ?? '').normalize('NFKC').toLocaleLowerCase().trim();
}

export function mountRoutingSection(controller, ui) {
    const { el, button, field, disclosure, toggle, showToast } = ui;
    const modes = [{ key: 'configured', label: '已配置' }, { key: 'all', label: '全部条目' }];
    let settings = {};
    let entries = [];
    let scope = 'configured';
    let firstSync = true;
    let entriesLoaded = false;
    let loadingTask = null;
    let loadError = '';
    let page = 0;
    let draft = null;
    let saving = false;
    let modelDirty = false;
    const editControls = new Map();

    const routeToggle = toggle('启用路由', async (checked) => {
        routeToggle.input.disabled = true;
        try {
            sync(await controller.onUpdateRouting({ enabled: checked }));
        } catch (error) {
            routeToggle.input.checked = Boolean(settings.enabled);
            showToast(error.message, 'error');
        } finally {
            routeToggle.input.disabled = false;
        }
    });
    const find = el('input', { type: 'search', className: 'lr-control', 'aria-label': '搜索规则', placeholder: '搜条目名、条件或关键词', onInput: resetPage });
    const books = el('select', { className: 'lr-control', 'aria-label': '按世界书筛选规则', onChange: resetPage });
    const count = el('span', { className: 'lr-muted', role: 'status' });
    const records = el('div', { className: 'lr-list' });
    const draftOutlet = el('div', { hidden: true });
    const status = el('p', { className: 'lr-feedback', role: 'status', hidden: true });
    const pageLabel = el('span', { className: 'lr-muted' });
    const prev = button('上一页', () => { page--; render(); });
    const next = button('下一页', () => { page++; render(); });
    const pager = el('div', { className: 'lr-pager' }, [prev, pageLabel, next]);
    const refresh = button('刷新条目', () => activate({ refresh: true }), 'lr-button-quiet');
    const scopes = modes.map(({ key, label }) => button(label, () => {
        scope = key;
        resetPage();
        if (key === 'all') void activate();
    }, 'lr-filter'));

    const apiFields = {
        endpoint: el('input', { type: 'url', className: 'lr-control', placeholder: 'https://api.example.com/v1' }),
        model: el('input', { type: 'text', className: 'lr-control', placeholder: '服务商提供的模型名称' }),
        apiKey: el('input', { type: 'password', className: 'lr-control', autocomplete: 'new-password' }),
        historyCount: el('input', { type: 'number', className: 'lr-control', min: 0, step: 1, value: '4' }),
        timeoutMs: el('input', { type: 'number', className: 'lr-control', min: 1, step: 1, value: '30000' }),
        prompt: el('textarea', { className: 'lr-control', rows: 3, placeholder: '留空使用默认提示词' }),
    };
    const modelText = el('span', { className: 'lr-muted' });
    const modelStatus = el('p', { className: 'lr-feedback', role: 'status', hidden: true });
    const clearKey = button('清除已保存的 Key', async () => {
        clearKey.disabled = true;
        try {
            sync(await controller.onUpdateRouting({ apiKey: '' }));
            apiFields.apiKey.value = '';
            showToast('已清除 API Key。');
        } catch (error) {
            showToast(error.message, 'error');
        } finally {
            clearKey.disabled = false;
        }
    }, 'lr-button-quiet');
    const modelSave = el('button', { type: 'submit', className: 'lr-button lr-button-primary', text: '保存模型设置' });
    const modelForm = el('form', { className: 'lr-form', onInput: () => { modelDirty = true; }, onSubmit: saveModel }, [
        field('API 地址', apiFields.endpoint),
        el('div', { className: 'lr-grid' }, [field('模型 ID', apiFields.model), field('API Key', apiFields.apiKey)]),
        disclosure('提示词与超时', [
            el('div', { className: 'lr-grid' }, [field('最近助手消息数', apiFields.historyCount), field('请求超时（毫秒）', apiFields.timeoutMs)]),
            field('系统提示词', apiFields.prompt),
        ]),
        modelStatus,
        el('div', { className: 'lr-actions' }, [clearKey, modelSave]),
    ]);
    const modelDetails = disclosure('模型设置', [modelForm], { end: modelText });
    modelDetails.addEventListener('toggle', () => { if (modelDetails.open && !modelDirty) fillModel(); });

    const root = el('div', { className: 'lr-routing' }, [
        el('div', { className: 'lr-page-heading' }, [el('h2', { text: '放行规则' }), routeToggle.root]),
        modelDetails,
        el('div', { className: 'lr-toolbar' }, [find, books]),
        el('div', { className: 'lr-list-heading' }, [el('div', { className: 'lr-filters', 'aria-label': '规则列表范围' }, scopes), refresh, count]),
        status, draftOutlet, records, pager,
    ]);

    function fillModel() {
        for (const [name, input] of Object.entries(apiFields)) {
            if (name !== 'apiKey') input.value = settings[name] ?? (name === 'historyCount' ? 4 : name === 'timeoutMs' ? 30000 : '');
        }
        apiFields.apiKey.placeholder = settings.hasApiKey ? '已填写' : '输入 API Key';
        clearKey.hidden = !settings.hasApiKey;
    }

    async function saveModel(event) {
        event.preventDefault();
        modelSave.disabled = true;
        modelStatus.hidden = true;
        const patch = Object.fromEntries(Object.entries(apiFields)
            .filter(([name]) => name !== 'apiKey')
            .map(([name, input]) => [name, input.type === 'number' ? Number(input.value || (name === 'historyCount' ? 4 : 30000)) : input.value.trim()]));
        if (apiFields.apiKey.value.trim()) patch.apiKey = apiFields.apiKey.value.trim();
        try {
            sync(await controller.onUpdateRouting(patch));
            apiFields.apiKey.value = '';
            modelDirty = false;
            modelDetails.open = false;
            showToast('已保存路由模型设置。');
        } catch (error) {
            modelStatus.textContent = error.message;
            modelStatus.hidden = false;
        } finally {
            modelSave.disabled = false;
        }
    }

    function joinedRows() {
        const nativeByKey = new Map(entries.map((item) => [keyFor(item), item]));
        const saved = new Map();
        for (const rule of settings.rules || []) {
            const item = nativeByKey.get(keyFor(rule));
            const row = { ...rule, ...item, configured: true, live: Boolean(item) };
            saved.set(keyFor(row), row);
        }
        const rows = [...saved.values()];
        if (scope === 'all') {
            for (const [key, item] of nativeByKey) {
                if (!saved.has(key)) rows.push({ ...item, live: true });
            }
        }
        return rows;
    }

    function clearStatus() {
        status.hidden = true;
        status.textContent = '';
    }

    function report(message) {
        status.textContent = message;
        status.hidden = !message;
    }

    function resetPage() {
        page = 0;
        render();
    }

    function render() {
        const focused = draft?.root.ownerDocument?.activeElement;
        const focusDraft = focused && draft.root.contains(focused);
        const rows = joinedRows();
        const previousBook = books.value;
        const bookNames = [...new Set(rows.map((row) => row.book))].sort((a, b) => a.localeCompare(b, 'zh-CN'));
        books.replaceChildren(el('option', { value: '', text: '全部世界书' }), ...bookNames.map((book) => el('option', { value: book, text: book })));
        books.value = bookNames.includes(previousBook) ? previousBook : '';
        const query = words(find.value);
        const matches = rows.filter((row) => (!books.value || row.book === books.value)
            && (!query || words(`${row.name} ${row.book} ${row.condition ?? ''} ${[].concat(row.keys || []).join(' ')}`).includes(query)));
        const maxPages = Math.ceil(matches.length / PAGE_SIZE) || 1;
        page = Math.min(Math.max(page, 0), maxPages - 1);
        scopes.forEach((control, index) => control.setAttribute('aria-pressed', String(scope === modes[index].key)));
        count.textContent = `${matches.length} 条${scope === 'configured' ? '已配置' : ''}`;
        prev.disabled = page === 0;
        next.disabled = page + 1 >= maxPages;
        pager.hidden = maxPages < 2;
        pageLabel.textContent = `第 ${page + 1} / ${maxPages} 页`;
        const visible = matches.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE);
        const printed = [];
        editControls.clear();
        for (const row of visible) {
            printed.push(renderRow(row));
            if (draft && keyFor(row) === keyFor(draft.row)) printed.push(draft.root);
        }
        draftOutlet.hidden = !draft || visible.some((row) => keyFor(row) === keyFor(draft.row));
        if (!draftOutlet.hidden) draftOutlet.replaceChildren(draft.root);
        const emptyText = loadingTask ? '正在读取当前聊天的世界书…'
            : query || books.value ? '没有匹配的条目。清空搜索或换一本世界书。'
                : scope === 'configured' ? '还没有规则。在「全部条目」中选择一个世界书条目开始编辑。'
                    : loadError || '当前聊天没有可用的世界书条目。绑定世界书后再刷新。';
        if (!printed.length) printed.push(el('p', { className: 'lr-empty', text: emptyText }));
        records.replaceChildren(...printed);
        if (focusDraft) focused.focus({ preventScroll: true });
    }

    function renderRow(row) {
        const editing = draft && keyFor(draft.row) === keyFor(row);
        const active = row.configured && row.enabled !== false && Boolean(row.condition?.trim());
        const label = row.disabled ? '世界书里已停用' : row.live ? (row.configured ? '' : '待设置') : (entriesLoaded ? '当前聊天未生效' : '');
        const enabled = toggle(`启用 ${row.name}`, async (checked) => {
            if (checked && !row.condition?.trim()) {
                enabled.input.checked = false;
                openEditor(row, true);
                return;
            }
            enabled.input.disabled = true;
            try {
                await writeRule({ ...row, enabled: checked });
            } catch (error) {
                enabled.input.checked = active;
                report(error.message);
            } finally {
                enabled.input.disabled = false;
            }
        }, { textVisible: false });
        enabled.input.checked = active;
        const edit = button(editing ? '编辑中' : '编辑', () => openEditor(row), 'lr-button-quiet');
        edit.setAttribute('aria-label', `编辑 ${row.name}`);
        edit.disabled = Boolean(editing);
        editControls.set(keyFor(row), edit);
        return el('div', { className: `lr-row${editing ? ' lr-row-active' : ''}` }, [
            el('div', { className: 'lr-row-body' }, [
                el('strong', { text: row.name }),
                el('p', { className: 'lr-muted', text: [row.book, label].filter(Boolean).join(' · ') }),
                row.condition ? el('p', { className: 'lr-rule-condition', text: row.condition }) : null,
            ]),
            el('div', { className: 'lr-row-actions' }, [enabled.root, edit]),
        ]);
    }

    function openEditor(row, enable = row.configured ? row.enabled !== false : true) {
        if (draft) {
            report('请先保存或取消正在编辑的规则。');
            draft.condition.focus();
            return;
        }
        clearStatus();
        const condition = el('textarea', { className: 'lr-control', rows: 3, value: row.condition || '', placeholder: '例如：角色正在问路或规划去码头的路线' });
        const enabled = toggle('保存后启用', () => {});
        enabled.input.checked = enable;
        const linked = new Set(row.linked || []);
        const linkChips = el('div', { className: 'lr-chips' });
        const linkSearch = el('input', { className: 'lr-control', type: 'search', 'aria-label': '搜索同书关联条目', placeholder: '搜同一本世界书的条目', onInput: renderLinks });
        const linkSelect = el('select', { className: 'lr-control', 'aria-label': '添加关联条目', onChange: () => {
            if (linkSelect.value) linked.add(linkSelect.value);
            renderLinks();
        } });

        function renderLinks() {
            const names = [...new Set(entries.filter((item) => item.book === row.book && item.name !== row.name && !linked.has(item.name)
                && words(item.name).includes(words(linkSearch.value))).map((item) => item.name))].sort((a, b) => a.localeCompare(b, 'zh-CN'));
            const hint = names.length > 40 ? '搜索以缩小范围，再选择条目' : names.length ? '选择要一起放行的条目' : '没有匹配的关联条目';
            linkSelect.replaceChildren(el('option', { value: '', text: hint }), ...names.slice(0, 40).map((name) => el('option', { value: name, text: name })));
            linkSelect.disabled = !names.length;
            linkChips.replaceChildren(...[...linked].map((name) => {
                const chip = button(`${name} ×`, () => { linked.delete(name); renderLinks(); }, 'lr-chip-button');
                chip.setAttribute('aria-label', `移除关联 ${name}`);
                return chip;
            }));
        }

        const errorText = el('p', { className: 'lr-feedback', role: 'status', hidden: true });
        const save = el('button', { type: 'submit', className: 'lr-button lr-button-primary', text: '保存规则' });
        const focusRow = () => (editControls.get(keyFor(row)) ?? find).focus({ preventScroll: true });
        const cancel = button('取消', () => { draft = null; render(); clearStatus(); focusRow(); });
        const remove = button('移除规则', async () => {
            if (remove.dataset.confirm !== 'true') {
                remove.dataset.confirm = 'true';
                remove.textContent = '确认移除';
                return;
            }
            if (saving) return;
            saving = true;
            try {
                const view = await controller.onRemoveRoutingRule({ book: row.book, name: row.name, uid: row.uid });
                draft = null;
                sync(view);
                showToast('已移除规则。');
                focusRow();
            } catch (error) {
                errorText.textContent = error.message;
                errorText.hidden = false;
            } finally {
                saving = false;
            }
        }, 'lr-button-quiet lr-danger');
        const draftRoot = el('form', { className: 'lr-rule-editor', onSubmit: async (event) => {
            event.preventDefault();
            if (saving) return;
            const text = condition.value.trim();
            if (!text) {
                errorText.textContent = '填写放行条件后再保存。';
                errorText.hidden = false;
                condition.focus();
                return;
            }
            saving = save.disabled = cancel.disabled = remove.disabled = true;
            try {
                const view = await controller.onSetRoutingRule({ book: row.book, name: row.name, uid: row.uid, condition: text, linked: [...linked], enabled: enabled.input.checked });
                draft = null;
                sync(view);
                showToast('规则已保存。');
                focusRow();
            } catch (error) {
                errorText.textContent = error.message;
                errorText.hidden = false;
            } finally {
                saving = save.disabled = cancel.disabled = remove.disabled = false;
            }
        } }, [
            el('div', { className: 'lr-editor-heading' }, [el('strong', { text: row.name }), enabled.root]),
            field('什么时候放行？', condition),
            row.keys?.length ? button('填入条目的关键词', () => {
                const hint = `提到${[].concat(row.keys).join('、')}中任一关键词时放行`;
                condition.value = condition.value.trim() ? `${condition.value.trim()}\n${hint}` : hint;
                condition.focus();
            }, 'lr-button-quiet') : null,
            disclosure('关联条目（同书）', [linkChips, linkSearch, linkSelect], { open: linked.size > 0 }),
            errorText,
            el('div', { className: 'lr-actions' }, [row.configured ? remove : null, cancel, save]),
        ]);
        draft = { row, root: draftRoot, condition, renderLinks };
        renderLinks();
        render();
        condition.focus();
    }

    async function writeRule(row) {
        const { book, name, uid, condition, linked, enabled } = row;
        sync(await controller.onSetRoutingRule({ book, name, uid, condition, linked: linked || [], enabled }));
    }

    function activate({ refresh: reload = false } = {}) {
        if (loadingTask) return loadingTask;
        if (entriesLoaded && !reload) return;
        refresh.disabled = true;
        clearStatus();
        loadingTask = Promise.resolve().then(() => controller.onLoadRoutingEntries?.()).then((list) => {
            entries = (list || []).filter((item) => item.book && item.name);
            entriesLoaded = true;
            loadError = '';
            draft?.renderLinks();
        }).catch((error) => {
            loadError = `读取世界书条目失败。${error.message}`;
            report(loadError);
        }).finally(() => {
            loadingTask = null;
            refresh.disabled = false;
            render();
        });
        render();
        return loadingTask;
    }

    function sync(view) {
        if (!view?.settings) return;
        settings = { ...view.settings, hasApiKey: view.hasApiKey ?? view.settings.hasApiKey ?? Boolean(view.settings.apiKey) };
        if (firstSync) {
            scope = settings.rules?.length ? 'configured' : 'all';
            firstSync = false;
        }
        routeToggle.input.checked = Boolean(settings.enabled);
        modelText.textContent = settings.model || '未配置';
        apiFields.apiKey.placeholder = settings.hasApiKey ? '已填写' : '输入 API Key';
        clearKey.hidden = !settings.hasApiKey;
        render();
    }

    render();
    return { root, activate, sync };
}
