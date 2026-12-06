/**
 * LoreSense - Automated Test Suite (Zero External Dependencies, Node.js ESM)
 * Covers all 12 core scenarios across worldbook adapter, query builder,
 * retrieval engine (local/rerank/decision/hybrid/1-shot LLM), injector, and storage.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
    SELECTIVE_LOGIC,
    parseWorldbookJson,
    exportWorldbookJson,
    resolveReadOnlyMacros,
    safeCompileRegex,
    matchEntryLexical,
    buildLinkGraph,
    buildScanCardText,
} from '../engine/worldbook_adapter.js';
import { buildRpQuery, rewriteIntentWithLlm } from '../engine/query_builder.js';
import {
    computeBm25Scores,
    requestRerankApi,
    requestDecisionApi,
    runSemanticWorldbookSearch,
    clearSwipeCache,
} from '../engine/retrieval_engine.js';
import { packWorldbookEntries, formatPromptPayload } from '../engine/injector.js';
import {
    idbListBooks,
    idbSaveBook,
    idbDeleteBook,
    idbGetChatRuntimeState,
    idbSaveChatRuntimeState,
    exportAllSnapshotJson,
    importSnapshotJson,
} from '../engine/storage.js';

const DEMO_RAW = JSON.parse(fs.readFileSync(new URL('../examples/demo-worldbook.json', import.meta.url), 'utf8'));

function createJsonResponse(payload, status = 200) {
    return {
        ok: status >= 200 && status < 300,
        status,
        async json() { return payload; },
        async text() { return JSON.stringify(payload); },
    };
}

const tests = [];
function test(name, fn) {
    tests.push({ name, fn });
}

test('Test 1: 解析 demo-worldbook.json 并验证蓝灯常驻、绿灯条目与双向无损导出', async () => {
    const parsed = parseWorldbookJson(DEMO_RAW, { bookId: 'demo', bookName: '雾港编年史' });
    assert.equal(parsed.entries.length, 12);
    assert.equal(parsed.stats.constant, 1);
    assert.equal(parsed.stats.active, 12);

    const sampleRaw = structuredClone(DEMO_RAW);
    sampleRaw.entries['0'].customStField = 'sentinel-42';
    sampleRaw.entries['0'].extensions = { keepMe: true };
    const parsedExt = parseWorldbookJson(sampleRaw, { bookId: 'ext_test' });
    const exported = exportWorldbookJson(parsedExt);
    assert.equal(Object.keys(exported.entries).length, 12);
    assert.equal(exported.entries['0'].customStField, 'sentinel-42');
    assert.equal(exported.entries['0'].extensions.keepMe, true);

    const card = buildScanCardText(parsed.entries[1], { charName: '沈清秋', userName: '林雾' });
    assert.ok(card.includes('沈清秋') && card.includes('霜鸣刃'));
});

test('Test 2: ST 宏只读替换（保留状态变量宏）与 ReDoS/非法正则安全降级', async () => {
    const tpl = '{{user}}看着{{char}}，HP={{getvar::hp}}，好感={{setvar::aff::10}}';
    const out = resolveReadOnlyMacros(tpl, { charName: '沈清秋', userName: '林雾' });
    assert.ok(out.includes('林雾') && out.includes('沈清秋'));
    assert.ok(out.includes('{{getvar::hp}}'));
    assert.ok(out.includes('{{setvar::aff::10}}'));

    const goodRe = safeCompileRegex('/雾港|钟楼/i');
    assert.ok(goodRe instanceof RegExp);
    assert.equal(goodRe.test('今夜雾港起风'), true);

    assert.equal(safeCompileRegex('/[unclosed(/i'), null);
    assert.equal(safeCompileRegex('/(a+)+$/'), null);
    assert.equal(safeCompileRegex('/([a-zA-Z]+)*b/'), null);
});

test('Test 3: matchEntryLexical 完整验证 AND_ANY、AND_ALL 与 NOT_ANY 硬排除护栏', async () => {
    const base = {
        uid: '101',
        keys: ['黑市', '旧港区'],
        secondaryKeys: ['暗号', '提灯'],
        selective: true,
        content: '午夜提灯报暗号进入黑市',
    };

    const andAny = { ...base, selectiveLogic: SELECTIVE_LOGIC.AND_ANY };
    assert.equal(matchEntryLexical(andAny, '我们在旧港区见到了提灯人').matched, true);
    assert.equal(matchEntryLexical(andAny, '我们在旧港区散步').matched, false);

    const andAll = { ...base, selectiveLogic: SELECTIVE_LOGIC.AND_ALL };
    assert.equal(matchEntryLexical(andAll, '黑市入口需要提灯并核对暗号').matched, true);
    assert.equal(matchEntryLexical(andAll, '黑市入口只需要提灯').matched, false);

    const notAny = {
        ...base,
        keys: ['圣堂'],
        secondaryKeys: ['观光', '游客'],
        selectiveLogic: SELECTIVE_LOGIC.NOT_ANY,
    };
    const okRes = matchEntryLexical(notAny, '潜入圣堂地下室调查');
    assert.equal(okRes.matched, true);
    assert.equal(okRes.excluded, false);

    const vetoRes = matchEntryLexical(notAny, '陪游客去圣堂观光拍照');
    assert.equal(vetoRes.matched, false);
    assert.equal(vetoRes.excluded, true);
});

test('Test 4: buildRpQuery 短句与代词自适应扩窗并展开实体', async () => {
    const msgs = [
        { role: 'user', name: '林雾', mes: '我们在白鸦圣堂地下室发现了「灰烬档案馆」的印章。' },
        { role: 'assistant', name: '沈清秋', mes: '那是大执事留下的信物，千万别在钟楼提起它。' },
        { role: 'user', name: '林雾', mes: '他还在那里吗？' },
    ];
    const q = buildRpQuery(msgs, { charName: '沈清秋', userName: '林雾', scanDepth: 1 });
    assert.equal(q.isShortOrDeictic, true);
    assert.ok(q.qSem.includes('灰烬档案馆'));
    assert.ok(q.mentionedEntities.includes('灰烬档案馆'));
    assert.ok(q.cacheKey.startsWith('lsq_'));
});

test('Test 5: 纯本地模式 (local) 零 API 检索与 buildLinkGraph 2-hop 扩散', async () => {
    const parsed = parseWorldbookJson(DEMO_RAW, { bookId: 'demo' });
    const graph = buildLinkGraph(parsed.entries);
    const hop1 = (graph.get('demo:6') || []).map((e) => e.targetId);
    assert.ok(hop1.includes('demo:7'), '赤铜怀表应链接至渡鸦邮局');
    const hop2 = (graph.get('demo:7') || []).map((e) => e.targetId);
    assert.ok(hop2.includes('demo:8'), '渡鸦邮局应链接至灰烬档案馆');

    const bm25 = computeBm25Scores(parsed.entries, '赤铜怀表');
    assert.ok((bm25.get('demo:6') || 0) > 0.5);

    let fetchCount = 0;
    clearSwipeCache();
    const res = await runSemanticWorldbookSearch({
        entries: parsed.entries,
        chatMessages: [{ is_user: true, name: '林雾', mes: '我低头摩挲着掌心的赤铜怀表，表盖微微发烫。' }],
        config: { mode: 'local', enableLinkExpansion: true, maxHops: 2 },
        fetchImpl: async () => { fetchCount++; throw new Error('should not call fetch'); },
    });

    assert.equal(fetchCount, 0);
    const ids = res.selected.map((s) => s.id);
    assert.ok(ids.includes('demo:6'), '直接命中赤铜怀表');
    assert.ok(ids.includes('demo:7'), '1-hop 命中渡鸦邮局');
    assert.ok(ids.includes('demo:8'), '2-hop 命中灰烬档案馆');
});

test('Test 6: 全量分块并发 Rerank 模式——无关键词隐喻也能精准命中', async () => {
    const parsed = parseWorldbookJson(DEMO_RAW, { bookId: 'demo' });
    const playerMsg = '她下意识攥紧发凉的左手腕，皮肤下仿佛有一圈无形铁丝越收越紧，痛得她几乎喘不过气。';

    const curseEntry = parsed.entries.find((e) => e.id === 'demo:2');
    assert.equal(matchEntryLexical(curseEntry, playerMsg).matched, false, '原生关键词必须为 0 命中');

    let calls = 0;
    const mockFetch = async (_url, init) => {
        calls++;
        assert.equal(_url, 'https://mock.local/v1/rerank');
        const body = JSON.parse(init.body);
        return createJsonResponse({
            results: body.documents.map((doc, idx) => ({
                index: idx,
                relevance_score: doc.includes('缚魂银契') ? 0.94 : 0.09,
            })),
        });
    };

    const direct = await requestRerankApi(playerMsg, ['无关', curseEntry.content], {
        baseUrl: 'https://mock.local/v1',
        apiKey: 'k',
        model: 'bge-reranker-v2-m3',
    }, { fetchImpl: mockFetch });
    assert.equal(direct.length, 2);

    calls = 0;
    clearSwipeCache();
    const res = await runSemanticWorldbookSearch({
        entries: parsed.entries,
        chatMessages: [{ is_user: true, name: '林雾', mes: playerMsg }],
        config: {
            mode: 'rerank',
            rerankBase: 'https://mock.local/v1',
            rerankKey: 'k',
            rerankModel: 'bge-reranker-v2-m3',
            rerankChunkSize: 4,
            rerankThreshold: 0.45,
        },
        fetchImpl: mockFetch,
    });

    assert.ok(calls >= 3, `11 条绿灯按 chunkSize=4 应分 3 块并发全扫，实际 ${calls}`);
    assert.ok(res.selected.some((s) => s.id === 'demo:2'), '无关键词隐喻必须命中缚魂银契');
});

test('Rerank 支持 OpenAI 兼容基础地址和完整聊天端点', async () => {
    const parsed = parseWorldbookJson(DEMO_RAW, { bookId: 'chat-rerank' });
    const query = '她攥住发凉的左手腕，皮肤下像有一圈铁丝收紧。';
    let calls = 0;
    const runChat = async (url, init) => {
        calls++;
        assert.equal(url, 'https://mock.local/v1/chat/completions');
        assert.equal(init.headers.Authorization, 'Bearer example');
        const body = JSON.parse(init.body);
        assert.equal(body.model, 'chat-model');
        assert.equal(body.messages[0].role, 'system');
        const input = JSON.parse(body.messages[1].content);
        assert.ok(input.query.includes(query));
        const results = input.documents.map((document, index) => ({
            index,
            score: document.includes('缚魂银契') ? 0.94 : 0.09,
        }));
        return createJsonResponse({
            choices: [{ message: { content: '```json\n' + JSON.stringify({ results }) + '\n```' } }],
        });
    };

    const result = await runSemanticWorldbookSearch({
        entries: parsed.entries,
        chatMessages: [{ is_user: true, mes: query }],
        config: {
            mode: 'rerank', rerankFormat: 'chat', rerankBase: 'https://mock.local/v1',
            rerankModel: 'chat-model', rerankKey: 'example', rerankChunkSize: 4, bypassCache: true,
        },
        fetchImpl: runChat,
    });
    assert.equal(result.modeUsed, 'rerank');
    assert.equal(calls, 3);
    assert.ok(result.selected.some(item => item.id === 'chat-rerank:2'));

    const direct = await requestRerankApi(query, ['无关', '缚魂银契'], {
        baseUrl: 'https://mock.local/v1/chat/completions/', model: 'chat-model', apiKey: 'example',
    }, { fetchImpl: runChat });
    assert.deepEqual(direct, [{ index: 0, relevanceScore: 0.09 }, { index: 1, relevanceScore: 0.94 }]);

    await assert.rejects(requestRerankApi(query, ['无关'], {
        baseUrl: 'https://mock.local/v1/chat/completions', model: 'chat-model',
    }, {
        fetchImpl: async () => createJsonResponse({ choices: [{ message: { content: '{"results":[{"index":2,"score":1}]}' } }] }),
    }), /未返回有效的条目分数/);
});

test('Test 7: Hybrid 模式——日常闲聊下黑历史因 vibe < 0.25 被防出戏硬拦截', async () => {
    const parsed = parseWorldbookJson(DEMO_RAW, { bookId: 'demo' });
    const mockFetch = async (url, init) => {
        const body = JSON.parse(init.body);
        if (String(url).includes('/rerank')) {
            return createJsonResponse({
                results: body.documents.map((doc, idx) => ({
                    index: idx,
                    relevance_score: (doc.includes('白昼社交') || doc.includes('孤儿院纵火案')) ? 0.84 : 0.08,
                })),
            });
        }
        // Native Decision response format
        const answers = {};
        const lines = String(body.input || body.state || '').split('\n');
        for (const line of lines) {
            const m = /^\[E(\d+)\]\s*(.*)$/.exec(line);
            if (!m) continue;
            const i = m[1];
            const txt = m[2];
            if (txt.includes('孤儿院纵火案')) {
                answers[`r_${i}`] = { score: 2.1 };
                answers[`v_${i}`] = { noul: 0.11 }; // Hard veto!
                answers[`n_${i}`] = { noul: 0.2 };
            } else if (txt.includes('白昼社交')) {
                answers[`r_${i}`] = { score: 2.8 };
                answers[`v_${i}`] = { noul: 0.94 };
                answers[`n_${i}`] = { noul: 0.90 };
            } else {
                answers[`r_${i}`] = { score: 0.1 };
                answers[`v_${i}`] = { noul: 0.5 };
                answers[`n_${i}`] = { noul: 0.05 };
            }
        }
        return createJsonResponse({ answers });
    };

    const rawDec = await requestDecisionApi('[E0] test', { r_0: { type: 'score' } }, {
        decisionKey: 'AIzaTest',
        decisionModel: 'gemini-decision-1',
    }, { fetchImpl: mockFetch });
    assert.ok(rawDec.answers);

    clearSwipeCache();
    const res = await runSemanticWorldbookSearch({
        entries: parsed.entries,
        chatMessages: [{ is_user: true, name: '林雾', mes: '今天上午阳光真温暖，去街角买杯少冰咖啡配肉桂卷吧！' }],
        config: {
            mode: 'hybrid',
            rerankBase: 'https://mock.local/v1',
            rerankKey: 'rk',
            rerankModel: 'bge-reranker-v2-m3',
            decisionKey: 'AIzaTest',
            vibeFloor: 0.25,
        },
        fetchImpl: mockFetch,
    });

    const selectedIds = res.selected.map((s) => s.id);
    assert.ok(selectedIds.includes('demo:4'), '高 vibe 日常状态应注入');
    assert.ok(!selectedIds.includes('demo:9'), 'vibe=0.11 的沉重黑历史必须被防出戏硬拦截');
    assert.ok(res.dropped.some((d) => d.id === 'demo:9' && d.reason.includes('氛围')));
});

test('Test 8: 1-shot LLM 意图拆解——潜台词改写后精准召回目标世界书', async () => {
    const parsed = parseWorldbookJson(DEMO_RAW, { bookId: 'demo' });
    const subtext = '他伸手按住腰间那块缠着褪色灰布的冰凉老伙计，准备一剑劈开眼前的以太屏障。';

    let llmCalls = 0;
    const mockFetch = async (url, init) => {
        assert.equal(url, 'https://mock-llm.local/v1/chat/completions?tenant=rewrite');
        assert.equal(init.headers.Authorization, 'Bearer sk');
        llmCalls++;
        return createJsonResponse({
            choices: [{
                message: {
                    content: JSON.stringify({
                        entities: ['霜鸣刃'],
                        intent: '角色准备拔出佩剑霜鸣刃斩断以太结界',
                        vibe: '紧张战斗',
                    }),
                },
            }],
        });
    };

    const rw = await rewriteIntentWithLlm(subtext, {
        baseUrl: 'https://mock-llm.local/v1/?tenant=rewrite',
        apiKey: 'sk',
        model: 'gpt-4o-mini',
    }, { fetchImpl: mockFetch });
    assert.equal(rw.used, true);
    assert.ok(rw.entities.includes('霜鸣刃'));

    llmCalls = 0;
    clearSwipeCache();
    const res = await runSemanticWorldbookSearch({
        entries: parsed.entries,
        chatMessages: [{ is_user: true, name: '林雾', mes: subtext }],
        config: {
            mode: 'local',
            llmIntentRewrite: true,
            llmBase: 'https://mock-llm.local/v1/chat/completions/?tenant=rewrite',
            llmKey: 'sk',
            llmModel: 'gpt-4o-mini',
        },
        fetchImpl: mockFetch,
    });

    assert.equal(llmCalls, 1);
    assert.ok(res.selected.some((s) => s.id === 'demo:1'), '意图拆解后必须命中佩剑「霜鸣刃」');
});

test('Test 9: 互斥组 group 竞争仲裁、sticky 续期与 cooldown 冷却状态更新', async () => {
    const parsed = parseWorldbookJson(DEMO_RAW, { bookId: 'demo' });
    clearSwipeCache();

    // Turn 1: Trigger both mood group entries (白昼+午夜) + sticky(暴雨) + cooldown(血月)
    const t1 = await runSemanticWorldbookSearch({
        entries: parsed.entries,
        chatMessages: [{ is_user: true, name: '林雾', mes: '白昼与午夜交替之际，暴雨封港，天边升起血月！' }],
        runtimeState: { chatId: 'c1', turnCounter: 0, stickyMap: {}, cooldownMap: {}, mutedIds: [] },
        config: { mode: 'local' },
    });

    const ids1 = t1.selected.map((s) => s.id);
    const moodWinners = ids1.filter((id) => id === 'demo:4' || id === 'demo:5');
    assert.equal(moodWinners.length, 1, '互斥组 char_mood_state 只能胜出 1 条');
    assert.ok(ids1.includes('demo:10'), 'Turn 1 命中暴雨戒严');
    assert.ok(ids1.includes('demo:11'), 'Turn 1 命中血月停摆');

    // Turn 2: No mention of 暴雨, still mentions 血月 -> 暴雨 stays via sticky, 血月 blocked via cooldown
    const t2 = await runSemanticWorldbookSearch({
        entries: parsed.entries,
        chatMessages: [{ is_user: true, name: '林雾', mes: '头顶的血月依然悬在钟楼上方。' }],
        runtimeState: t1.nextRuntimeState,
        config: { mode: 'local' },
    });

    const ids2 = t2.selected.map((s) => s.id);
    assert.ok(ids2.includes('demo:10'), 'Turn 2 暴雨戒严应通过 sticky 续期保留');
    assert.ok(!ids2.includes('demo:11'), 'Turn 2 血月停摆应处于 cooldown 冷却被拦截');
});

test('Test 10: 绝不截断单条正文，且不设死板条数上限', async () => {
    const longBody = '甲'.repeat(600);
    const shortEntries = Array.from({ length: 12 }, (_, i) => ({
        id: `s_${i}`,
        title: `短设定 ${i}`,
        score: 0.9 - i * 0.01,
        entry: { id: `s_${i}`, title: `短设定 ${i}`, order: 100 - i, content: `完整短设定内容_${i}_绝不截断` },
    }));
    const oversized = {
        id: 'huge',
        title: '超长设定',
        score: 0.5,
        entry: { id: 'huge', title: '超长设定', order: 50, content: longBody },
    };

    const packed = packWorldbookEntries({
        selected: [...shortEntries, oversized],
        maxTotalChars: 500,
    });

    // All 12 short entries fit (~180 chars total), oversized (600 chars) goes to overflowedEntries intact
    assert.equal(packed.injectedEntries.length, 12, '12 条短世界书全部完整进场，不被 maxScenes 误杀');
    assert.equal(packed.overflowedEntries.length, 1);
    for (const item of packed.injectedEntries) {
        assert.equal(item.entry.content.endsWith('绝不截断'), true);
    }

    const formatted = formatPromptPayload(packed.injectedEntries, { defaultDepth: 3 });
    assert.equal(formatted.depth, 3);
    assert.ok(formatted.text.includes('<loresense_worldbook>'));
});

test('Test 11: 超时熔断优雅退化至本地 + Swipe 0ms 缓存命中', async () => {
    const parsed = parseWorldbookJson(DEMO_RAW, { bookId: 'demo' });
    const slowFetch = (_url, init) => new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new Error('Aborted due to timeout')));
    });

    clearSwipeCache();
    const res1 = await runSemanticWorldbookSearch({
        entries: parsed.entries,
        chatMessages: [{ is_user: true, name: '林雾', mes: '拔出霜鸣刃！' }],
        config: {
            mode: 'rerank',
            rerankBase: 'https://slow.local/v1',
            rerankKey: 'k',
            rerankModel: 'bge-reranker-v2-m3',
            timeoutMs: 220,
        },
        fetchImpl: slowFetch,
    });

    assert.equal(res1.modeUsed, 'local', '超时后必须优雅降级到本地模式');
    assert.ok(res1.selected.some((s) => s.id === 'demo:1'), '降级后仍应靠本地关键词命中霜鸣刃');

    // Swipe cache hit on identical turn
    const res2 = await runSemanticWorldbookSearch({
        entries: parsed.entries,
        chatMessages: [{ is_user: true, name: '林雾', mes: '拔出霜鸣刃！' }],
        config: {
            mode: 'rerank',
            rerankBase: 'https://slow.local/v1',
            rerankKey: 'k',
            rerankModel: 'bge-reranker-v2-m3',
            timeoutMs: 220,
        },
        fetchImpl: async () => { throw new Error('Swipe cache hit should not call fetch'); },
    });

    assert.equal(res2.reused, true, '相同对话轮次 Swipe 应命中 0ms 缓存');
    assert.equal(res2.tookMs, 0);
});

test('Test 12: 存储模块内存降级 CRUD 与快照导出/导入往返一致性', async () => {
    const parsed = parseWorldbookJson(DEMO_RAW, { bookId: 'snap_book', bookName: '快照测试书' });
    await idbSaveBook(parsed);
    const listed = await idbListBooks();
    assert.ok(listed.some((b) => b.bookId === 'snap_book'));

    await idbSaveChatRuntimeState('chat_snap', { turnCounter: 5, stickyMap: { 'snap_book:10': 7 }, cooldownMap: {}, mutedIds: ['snap_book:9'] });
    const st = await idbGetChatRuntimeState('chat_snap');
    assert.equal(st.turnCounter, 5);
    assert.deepEqual(st.mutedIds, ['snap_book:9']);

    const snapJson = await exportAllSnapshotJson();
    await idbDeleteBook('snap_book');
    assert.equal((await idbListBooks()).some((b) => b.bookId === 'snap_book'), false);

    const restored = await importSnapshotJson(snapJson);
    assert.ok(restored.importedBooks >= 1);
    assert.equal((await idbListBooks()).some((b) => b.bookId === 'snap_book'), true);
});

test('Test 13: 默认不硬编码 max_tokens/temperature/关思考，且 0=不限制原样透传', async () => {
    const capturedBodies = [];
    const captureFetch = async (_url, init) => {
        capturedBodies.push(JSON.parse(init.body));
        return createJsonResponse({
            choices: [{ message: { content: JSON.stringify({ entities: ['霜鸣刃'], intent: '拔剑战斗', vibe: '紧张' }) } }],
        });
    };

    const longMsg = '长对话内容'.repeat(400); // 2000 chars (> old 1400/460 caps)
    const q = buildRpQuery([{ role: 'user', name: '林雾', mes: longMsg }], { scanDepth: 20 });
    assert.ok(q.qSem.includes(longMsg), '默认不应对对话做静默短截断');

    await rewriteIntentWithLlm(q.qSem, {
        baseUrl: 'https://mock.local/v1',
        apiKey: 'sk',
        model: 'modern-reasoner',
    }, { fetchImpl: captureFetch });
    const defaultBody = capturedBodies[0];
    assert.equal('max_tokens' in defaultBody, false, '默认严禁发送硬编码 max_tokens');
    assert.equal('temperature' in defaultBody, false, '默认严禁发送硬编码 temperature');
    assert.equal('thinking' in defaultBody, false, '默认严禁关闭思考');
    assert.ok(defaultBody.messages[1].content.includes(longMsg), '默认不应对输入查询做 1400 字静默截断');

    await rewriteIntentWithLlm('短查询', {
        baseUrl: 'https://mock.local/v1',
        apiKey: 'sk',
        model: 'modern-reasoner',
        maxTokens: 512,
        temperature: 0.3,
        reasoningEffort: 'medium',
    }, { fetchImpl: captureFetch });
    const explicitBody = capturedBodies[1];
    assert.equal(explicitBody.max_tokens, 512);
    assert.equal(explicitBody.temperature, 0.3);
    assert.equal(explicitBody.reasoning_effort, 'medium');

    const manyKeysEntry = { title: '多键测试', keys: Array.from({ length: 15 }, (_, i) => `键${i}`), content: '甲'.repeat(2500) };
    const fullCard = buildScanCardText(manyKeysEntry, { maxChars: 0 });
    assert.ok(fullCard.includes('键14'), '不得静默截断第 9 个以后的关键词');
    assert.ok(fullCard.length > 2500, 'maxChars=0 时应完整输出不截断');
});

test('Test 14: Decision 通过 OpenAI 兼容基础地址调用模型并拦截低氛围分条目', async () => {
    const parsed = parseWorldbookJson(DEMO_RAW, { bookId: 'demo' });
    let capturedDecisionBody = null;
    const mockOpenAiDecision = async (url, init) => {
        assert.equal(url, 'https://proxy.example.com/v1/chat/completions?tenant=decision');
        assert.equal(init.headers.Authorization, 'Bearer sk-test');
        capturedDecisionBody = JSON.parse(init.body);
        const userText = capturedDecisionBody.messages[1].content;
        const decisions = [];
        for (const line of userText.split('\n')) {
            const m = /^\[E(\d+)\]\s*\(id=([^)]+)\)\s*(.*)$/.exec(line);
            if (!m) continue;
            const idx = Number(m[1]);
            const id = m[2];
            const txt = m[3];
            if (txt.includes('孤儿院纵火案')) {
                decisions.push({ index: idx, id, relevance: 0.8, vibe: 0.1, need: 0.2, reason: '日常闲聊不宜弹沉重黑历史' });
            } else if (txt.includes('白昼社交')) {
                decisions.push({ index: idx, id, relevance: 0.92, vibe: 0.95, need: 0.9, reason: '符合日常氛围' });
            } else {
                decisions.push({ index: idx, id, relevance: 0.05, vibe: 0.5, need: 0.05, reason: '无关' });
            }
        }
        return createJsonResponse({ choices: [{ message: { content: JSON.stringify({ decisions }) } }] });
    };

    clearSwipeCache();
    const res = await runSemanticWorldbookSearch({
        entries: parsed.entries,
        chatMessages: [{ is_user: true, name: '林雾', mes: '阳光真好，一起去街角买杯咖啡吧。' }],
        config: {
            mode: 'decision',
            decisionBase: 'https://proxy.example.com/v1/?tenant=decision',
            decisionKey: 'sk-test',
            decisionModel: 'gpt-4o-mini',
            vibeFloor: 0.25,
        },
        fetchImpl: mockOpenAiDecision,
    });

    assert.equal('temperature' in capturedDecisionBody, false, 'OpenAI Decision 默认不硬编码 temperature');
    assert.equal('max_tokens' in capturedDecisionBody, false, 'OpenAI Decision 默认不硬编码 max_tokens');
    assert.ok(res.selected.some((s) => s.id === 'demo:4'), '应命中白昼社交');
    assert.ok(!res.selected.some((s) => s.id === 'demo:9'), '应拦截低 vibe 黑历史');
});

test('Test 15: includeConstantInInjection="local" 仅注入本地世界书蓝灯，避免与 ST 原生双重注入', async () => {
    const packed = packWorldbookEntries({
        pinned: [
            { id: 'st:0', title: 'ST蓝灯', entry: { id: 'st:0', order: 10, content: 'ST原生蓝灯内容', _bookSource: 'st' } },
            { id: 'local:0', title: '本地蓝灯', entry: { id: 'local:0', order: 20, content: '本地导入蓝灯内容', _bookSource: 'local' } },
        ],
        selected: [
            { id: 'st:1', title: '绿灯命中', score: 0.9, entry: { id: 'st:1', order: 30, content: '语义命中内容', _bookSource: 'st' } },
        ],
        includeConstantInInjection: 'local',
    });
    const ids = packed.injectedEntries.map((x) => x.id);
    assert.ok(!ids.includes('st:0'), 'ST 原生书蓝灯交由 ST 自身注入，避免重复');
    assert.ok(ids.includes('local:0'), '本地导入书蓝灯必须注入，不得丢失');
    assert.ok(ids.includes('st:1'), '绿灯语义命中正常注入');
});

test('Test 16: Decision 非法字符串分数不得产生 NaN 穿透拦截，且空消息保留本地蓝灯', async () => {
    const parsed = parseWorldbookJson(DEMO_RAW, { bookId: 'demo' });
    clearSwipeCache();
    const badDecisionFetch = async () => createJsonResponse({
        choices: [{
            message: {
                content: JSON.stringify({
                    decisions: [{ index: 0, relevance: 'very_high', vibe: 'bad', need: 'yes' }],
                }),
            },
        }],
    });

    const res = await runSemanticWorldbookSearch({
        entries: parsed.entries.slice(0, 3),
        chatMessages: [{ is_user: true, name: '林雾', mes: '随便聊聊今天天气' }],
        config: {
            mode: 'decision',
            decisionBase: 'https://proxy.example.com/v1/chat/completions',
            decisionKey: 'sk-test',
            decisionModel: 'gpt-4o-mini',
            vibeFloor: 0.25,
        },
        fetchImpl: badDecisionFetch,
    });
    assert.equal(res.selected.length, 0, '非数字字符串评分回落为 0，不得穿透阈值');
    for (const d of res.dropped) {
        assert.equal(Number.isNaN(d.score), false, 'dropped.score 不得为 NaN');
    }

    clearSwipeCache();
    const emptyRes = await runSemanticWorldbookSearch({
        entries: [{ id: 'local:0', title: '本地蓝灯', constant: true, content: '世界观基调', _bookSource: 'local' }],
        chatMessages: [],
        config: { mode: 'local' },
    });
    assert.equal(emptyRes.skipped, false, '存在蓝灯常驻条目时，空消息不应置 skipped=true 清空蓝灯');
    assert.equal(emptyRes.pinned.length, 1);
});

test('Test 17: Decision 始终使用同一个 Key，429 时直接返回错误', async () => {
    const usedKeys = [];
    let status = 429;
    const fetchImpl = async (url, init) => {
        assert.equal(url, 'https://generativelanguage.googleapis.com/v1beta/decisions');
        usedKeys.push(init.headers['x-goog-api-key']);
        return createJsonResponse({ answers: { r_0: { score: 2 } } }, status);
    };
    const cfg = { decisionKey: 'AIzaTest', decisionModel: 'gemini-decision-1' };
    const questions = { r_0: { type: 'score' } };
    await assert.rejects(requestDecisionApi('[E0] a', questions, cfg, { fetchImpl }), /Decision HTTP 429/);
    assert.deepEqual(usedKeys, ['AIzaTest']);
    status = 200;
    const result = await requestDecisionApi('[E0] b', questions, cfg, { fetchImpl });
    assert.equal(result.answers.r_0.score, 2);
    assert.deepEqual(usedKeys, ['AIzaTest', 'AIzaTest']);
});

test('Decision 保持完整 Chat Completions、Decisions、SystemOne 地址及各自请求格式', async () => {
    const questions = { r_0: { type: 'score' } };
    const fetchImpl = async (url, init) => createJsonResponse({
        url,
        body: JSON.parse(init.body),
        headers: init.headers,
    });
    const chatUrl = 'https://gateway.example/v1/chat/completions?tenant=chat';
    const chat = await requestDecisionApi('[E0] x', questions, { apiKey: 'test', baseUrl: chatUrl, model: 'subq-custom' }, { fetchImpl });
    assert.equal(chat.url, chatUrl);
    assert.equal(chat.headers.Authorization, 'Bearer test');
    assert.equal(chat.body.messages[1].content, '[E0] x');

    const decisionsUrl = 'https://gateway.example/decisions?tenant=native';
    const decisions = await requestDecisionApi('[E0] x', questions, { apiKey: 'test', baseUrl: decisionsUrl }, { fetchImpl });
    assert.equal(decisions.url, decisionsUrl);
    assert.equal(decisions.body.input, '[E0] x');
    assert.deepEqual(decisions.body.questions, questions);

    const systemOneUrl = 'https://gateway.example/v1/systemone?tenant=native';
    const systemOne = await requestDecisionApi('[E0] x', questions, { apiKey: 'test', baseUrl: systemOneUrl }, { fetchImpl });
    assert.equal(systemOne.url, systemOneUrl);
    assert.equal(systemOne.body.state, '[E0] x');
    assert.deepEqual(systemOne.body.questions, questions);
});

let passed = 0;
let failed = 0;
for (const t of tests) {
    try {
        await t.fn();
        console.log(`✅ PASS | ${t.name}`);
        passed++;
    } catch (err) {
        console.error(`❌ FAIL | ${t.name}`);
        console.error(`   ${err?.stack || err}`);
        failed++;
    }
}

console.log(`\n=== LoreSense Test Summary: ${passed}/${tests.length} passed, ${failed} failed ===`);
if (failed > 0) process.exit(1);
