const MODES = [
    { value: 'local', label: '纯本地 · 直接可用', hint: '用词和文本相关度挑设定。关闭意图拆解时，检索全在本地完成。' },
    { value: 'embedding', label: '向量检索 · Embedding', hint: '先用向量找意思相近的设定。启用后，检索文本与当前聊天允许检索的条目摘要会发往你填写的接口。' },
    { value: 'embedding_rerank', label: '向量 + 重排', hint: '向量先找候选，再交给重排模型复审。关键词命中和黏性条目不被这一轮预筛丢弃。' },
    { value: 'rerank', label: 'Rerank · 按相关度排序', hint: '让重排模型给候选条目打相关度分，适合关键词经常换说法的对话。' },
    { value: 'decision', label: 'Decision · 判断情境', hint: '让模型判断相关度、氛围和当前情境是否需要这条设定。' },
    { value: 'hybrid', label: 'Hybrid · 排序后复核', hint: '用 Rerank 排序，再由 Decision 复核。需要填写两个接口。' },
    { value: 'auto', label: '自动 · 按已配置模型选择', hint: '按已填写的接口，在本地、重排、情境判断或混合模式中选择。' },
];

const SOURCE_LABELS = {
    global: '全局', character: '角色', auxiliary: '角色附属', chat: '聊天', persona: '人设',
};

export function mountSemanticSection(controller, ui) {
    const { el, button, field, disclosure, toggle, showToast } = ui;
    let cfg = {};
    let books = [];
    let loading = false;
    let scanning = false;
    let booksError = '';
    let selected = new Set();
    let modelDirty = false;

    const enabled = toggle('启用检索', async (checked) => {
        enabled.input.disabled = true;
        try {
            await controller.onUpdateConfig({ enabled: checked });
        } catch (error) {
            enabled.input.checked = Boolean(cfg.enabled);
            showToast(error.message, 'error');
        } finally {
            enabled.input.disabled = false;
        }
    });
    const bookStatus = el('p', { className: 'lr-muted', role: 'status' });
    const bookList = el('div', { className: 'lr-list lr-books' });
    const search = el('input', { className: 'lr-control', type: 'search', 'aria-label': '搜索世界书', placeholder: '搜世界书', onInput: renderBooks });
    const scopeOptions = [{ value: 'all', text: '全部世界书' }, { value: 'selected', text: '已勾选' }, { value: 'active', text: '当前聊天生效' }];
    const scope = el('select', { className: 'lr-control', 'aria-label': '筛选世界书', onChange: renderBooks }, scopeOptions.map((option) => el('option', option)));
    const scan = button('重新扫描', async () => {
        if (scanning) return;
        scanning = true;
        booksError = '';
        renderBooks();
        try {
            const result = await controller.onScanWorldbooks();
            if (Array.isArray(result)) books = result;
            else if (Array.isArray(result?.books)) books = result.books;
        } catch (error) {
            booksError = error.message || '读取世界书失败。';
        } finally {
            scanning = false;
            renderBooks();
        }
    });
    scan.hidden = typeof controller.onScanWorldbooks !== 'function';

    function bookIsActive(book) {
        return Boolean(book.active || book.isActive || book.current);
    }

    function renderBooks() {
        const busy = loading || scanning;
        const filter = search.value.trim().toLocaleLowerCase();
        const visible = books.filter((book) => (book.bookName || book.bookId).toLocaleLowerCase().includes(filter)
            && (scope.value !== 'selected' || selected.has(book.bookId)) && (scope.value !== 'active' || bookIsActive(book)));
        scan.disabled = busy;
        bookStatus.textContent = busy ? '正在扫描世界书…' : booksError || `找到 ${books.length} 本 · 已选 ${books.filter((book) => selected.has(book.bookId)).length} 本`;
        bookList.replaceChildren(...visible.map(renderBook));
        if (!visible.length) {
            const empty = busy ? '正在读取酒馆的世界书目录…'
                : booksError ? '点击「重新扫描」重试。'
                    : filter ? '没有匹配的世界书。' : (scope.value === 'selected' ? '还没有勾选世界书。' : scope.value === 'active' ? '没有当前聊天生效的世界书。' : '酒馆里暂未发现世界书。');
            bookList.append(el('p', { className: 'lr-empty', text: empty }));
        }
    }

    function renderBook(book) {
        const title = book.bookName || book.bookId;
        const checked = selected.has(book.bookId);
        const input = el('input', { type: 'checkbox', checked, onChange: async () => {
            input.disabled = true;
            try {
                await controller.onToggleBook(book.bookId, input.checked);
                const next = new Set(selected);
                if (input.checked) next.add(book.bookId);
                else next.delete(book.bookId);
                selected = next;
                renderBooks();
            } catch (error) {
                input.checked = checked;
                showToast(error.message, 'error');
            } finally {
                input.disabled = false;
            }
        } });
        const sources = Array.isArray(book.sources) ? book.sources : [];
        const labels = [...new Set(sources.map((source) => SOURCE_LABELS[source]).filter(Boolean))];
        const count = book.count ?? book.entryCount;
        const meta = [Number.isFinite(count) ? `${count} 条条目` : '', ...labels, bookIsActive(book) ? '' : '当前聊天未启用，不参与检索'].filter(Boolean).join(' · ');
        return el('label', { className: 'lr-row lr-book-row' }, [
            input,
            el('div', { className: 'lr-row-body' }, [el('strong', { text: title }), meta ? el('p', { className: 'lr-muted', text: meta }) : null]),
            bookIsActive(book) ? el('span', { className: 'lr-pill', text: '当前生效' }) : null,
        ]);
    }

    const mode = el('select', { className: 'lr-control', onChange: updateModeFields }, MODES.map(({ value, label }) => el('option', { value, text: label })));
    const modeText = el('span', { className: 'lr-muted' });
    const modeHint = el('p', { className: 'lr-muted' });
    const intent = el('input', { type: 'checkbox' });
    const fields = new Map();
    const limits = new Map();
    const inputField = (key, title, type = 'text', attrs = {}, target = fields) => {
        const input = el('input', { className: 'lr-control', type, ...attrs });
        target.set(key, input);
        return field(title, input);
    };
    const rerankFormat = el('select', { className: 'lr-control' }, [
        el('option', { value: 'rerank', text: '专用重排接口' }),
        el('option', { value: '', text: '请选择专用重排服务', disabled: true }),
        el('option', { value: 'xfyun', text: '讯飞星辰重排' }),
    ]);
    fields.set('rerankFormat', rerankFormat);
    const xfyunHint = el('p', { className: 'lr-muted', hidden: true,
        text: '请从星辰已发布的重排服务复制 API 地址、服务模型 ID 和 API Key。兼容 /v2、旧 /v1 和完整 /rerank 地址。' });
    const legacyRerankHint = el('p', { className: 'lr-muted', hidden: true,
        text: '旧版聊天模型打分已停用。请选专用重排接口，填入新的重排服务配置再保存。' });
    function syncRerankFormat() {
        legacyRerankHint.hidden = rerankFormat.value !== '';
        const xfyun = rerankFormat.value === 'xfyun';
        xfyunHint.hidden = !xfyun;
        fields.get('rerankBase').placeholder = xfyun ? 'https://maas-api.cn-huabei-1.xf-yun.com/v2' : 'https://api.example.com/v1';
    }
    rerankFormat.addEventListener('change', syncRerankFormat);
    const rerank = el('div', { className: 'lr-model-group' }, [
        el('h3', { text: 'Rerank 重排接口' }),
        field('接口类型', rerankFormat),
        xfyunHint, legacyRerankHint,
        inputField('rerankBase', 'API 地址', 'url', { placeholder: 'https://api.example.com/v1' }),
        el('div', { className: 'lr-grid' }, [inputField('rerankModel', '模型 ID'), inputField('rerankKey', 'API Key', 'password', { autocomplete: 'new-password' })]),
    ]);
    const embedding = el('div', { className: 'lr-model-group' }, [
        el('h3', { text: 'Embedding 向量接口' }),
        inputField('embeddingBase', 'API 地址', 'url', { placeholder: 'https://api.siliconflow.cn/v1' }),
        el('div', { className: 'lr-grid' }, [inputField('embeddingModel', '向量模型 ID'), inputField('embeddingKey', 'API Key', 'password', { autocomplete: 'new-password' })]),
        el('p', { className: 'lr-muted', text: '支持硅基流动、讯飞星辰等 OpenAI 兼容接口，基础地址或完整 /embeddings 均可。请填写向量模型 ID，不要填重排或聊天模型。' }),
    ]);
    const decision = el('div', { className: 'lr-model-group' }, [
        el('h3', { text: 'Decision 情境判断接口' }),
        inputField('decisionBase', 'API 地址', 'url', { placeholder: 'OpenAI 兼容地址，留空用 Gemini' }),
        el('div', { className: 'lr-grid' }, [inputField('decisionModel', '模型 ID'), inputField('decisionKey', 'API Key', 'password', { autocomplete: 'new-password' })]),
    ]);
    const save = el('button', { type: 'submit', className: 'lr-button lr-button-primary', text: '保存检索设置' });
    const modelForm = el('form', { className: 'lr-form', onInput: () => { modelDirty = true; }, onChange: () => { modelDirty = true; }, onSubmit: saveSettings }, [
        field('检索方式', mode), modeHint, embedding, rerank, decision,
        disclosure('意图拆解', [
            el('label', { className: 'lr-check-label' }, [intent, '用聊天模型改写检索词']),
            el('p', { className: 'lr-muted', text: '例如把「那里怎么走」改成「码头路线」。开启后会多一次模型调用。' }),
            inputField('llmBase', 'API 地址', 'url', { placeholder: 'OpenAI 兼容地址' }),
            el('div', { className: 'lr-grid' }, [inputField('llmModel', '模型 ID'), inputField('llmKey', 'API Key', 'password', { autocomplete: 'new-password' })]),
            el('div', { className: 'lr-grid' }, [
                inputField('maxTokens', '回复 Token 上限', 'number', { min: 0 }),
                inputField('temperature', '温度', 'number', { min: 0, step: 'any' }),
                inputField('reasoningEffort', '推理强度', 'text', { placeholder: '留空沿用模型默认' }),
            ]),
        ]),
        disclosure('检索上限与阈值', [el('div', { className: 'lr-grid' }, [
            inputField('maxTotalChars', '注入字数上限', 'number', { min: 0, placeholder: '16000；0 不限' }),
            inputField('timeoutMs', '请求超时（毫秒）', 'number', { min: 1, placeholder: '2500' }),
            inputField('vibeFloor', '氛围分下限', 'number', { min: 0, max: 1, step: 'any', placeholder: '0.25' }),
            inputField('scanCardMaxChars', '扫描摘要字数', 'number', { min: 0, placeholder: '2000；0 不限' }, limits),
            inputField('hybridDecisionCap', 'Hybrid 复核条数', 'number', { min: 0, placeholder: '40；0 不限' }, limits),
        ])]),
        el('div', { className: 'lr-actions' }, [save]),
    ]);
    const modelDetails = disclosure('检索方式与模型', [modelForm], { end: modeText });
    modelDetails.addEventListener('toggle', () => { if (modelDetails.open && !modelDirty) populateSettings(); });

    const tryInput = el('input', { className: 'lr-control', type: 'text', 'aria-label': '试跑对话', placeholder: '例如：潮汐退下后，码头还能走吗？' });
    const tryResult = el('p', { className: 'lr-muted', role: 'status', text: '试跑结果只显示在这里。' });
    const tryButton = el('button', { type: 'submit', className: 'lr-button lr-button-primary', text: '试跑' });
    const tryForm = el('form', { className: 'lr-try-form', onSubmit: async (event) => {
        event.preventDefault();
        const query = tryInput.value.trim();
        if (!query || tryButton.disabled) return;
        if (!selected.size) {
            tryResult.textContent = '勾选至少一本世界书后再试跑。';
            return;
        }
        tryButton.disabled = true;
        tryResult.textContent = '正在检索…';
        try {
            const result = await controller.onRunSandboxTest(query);
            const matches = (result?.selected || []).map((hit) => hit.title || hit.entry?.title || hit.id).filter(Boolean);
            if (result?.trace?.fallbackNote) {
                tryResult.textContent = result.trace.fallbackNote + (matches.length ? '；命中：' + matches.join('、') : '');
                return;
            }
            tryResult.textContent = matches.length ? `命中 ${matches.length} 条 · ${matches.join('、')}` : '这句话没有命中条目。';
        } catch (error) {
            tryResult.textContent = `试跑失败。${error.message}`;
        } finally {
            tryButton.disabled = false;
        }
    } }, [tryInput, tryButton]);

    function updateModeFields() {
        modeHint.textContent = MODES.find((item) => item.value === mode.value)?.hint || '';
        embedding.hidden = !['embedding', 'embedding_rerank'].includes(mode.value);
        rerank.hidden = !['auto', 'rerank', 'hybrid', 'embedding_rerank'].includes(mode.value);
        decision.hidden = !['auto', 'decision', 'hybrid'].includes(mode.value);
    }

    function populateSettings() {
        mode.value = cfg.mode || 'auto';
        intent.checked = Boolean(cfg.llmIntentRewrite);
        for (const [key, input] of fields) input.value = cfg[key] ?? '';
        rerankFormat.value = cfg.rerankFormat === 'chat' ? '' : cfg.rerankFormat || 'rerank';
        syncRerankFormat();
        for (const [key, input] of limits) input.value = cfg.retrievalLimits?.[key] ?? '';
        updateModeFields();
    }

    async function saveSettings(event) {
        event.preventDefault();
        save.disabled = true;
        const patch = { mode: mode.value, llmIntentRewrite: intent.checked };
        for (const [key, input] of fields) {
            const value = input.value.trim();
            patch[key] = input.type === 'number' ? (value ? Number(value) : undefined) : value;
        }
        if (!patch.rerankFormat) delete patch.rerankFormat; // Keep legacy settings inactive until explicitly reconfigured.
        const retrievalLimits = { ...(cfg.retrievalLimits || {}) };
        for (const [key, input] of limits) {
            if (input.value !== '') retrievalLimits[key] = Number(input.value);
            else delete retrievalLimits[key];
        }
        patch.retrievalLimits = retrievalLimits;
        try {
            await controller.onUpdateConfig(patch);
            modelDirty = false;
            showToast('已保存检索设置。');
        } catch (error) {
            showToast(error.message, 'error');
        } finally {
            save.disabled = false;
        }
    }

    const root = el('div', { className: 'lr-semantic' }, [
        el('div', { className: 'lr-page-heading' }, [el('h2', { text: '检索哪些世界书' }), enabled.root]),
        el('div', { className: 'lr-list-heading' }, [bookStatus, scan]),
        el('div', { className: 'lr-toolbar' }, [search, scope]),
        bookList, modelDetails,
        el('section', { className: 'lr-section' }, [el('h3', { text: '试跑一条对话' }), tryForm, tryResult]),
    ]);

    function sync(state) {
        if ('books' in state) books = state.books || [];
        if (state.config) {
            cfg = state.config;
            enabled.input.checked = Boolean(cfg.enabled);
            const currentMode = MODES.find((item) => item.value === (cfg.mode || 'auto'));
            modeText.textContent = currentMode?.label.split(' · ')[0] || '自动';
        }
        selected = new Set(!cfg.booksInitialized && !cfg.enabledBookIds?.length
            ? books.filter(bookIsActive).map(book => book.bookId) : cfg.enabledBookIds || []);
        if ('booksLoading' in state) loading = Boolean(state.booksLoading);
        if ('booksError' in state) booksError = state.booksError?.message || state.booksError || '';
        renderBooks();
    }

    renderBooks();
    return { root, sync };
}
