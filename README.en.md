# LoreRouter

LoreRouter combines semantic World Info retrieval and condition-based routing in one TauriTavern and SillyTavern extension. Configure conditions for individual rules and choose the World Info books you want to search.

## Install and open

In TauriTavern or SillyTavern, open **Extensions → Install Extension**. Paste https://github.com/kaelisvespera/ST-LoreRouter.git and use the **main** branch. Open **LoreRouter** from Extensions or the wand menu. Tap outside the panel or use its close button to dismiss it.

## Use it

- **规则路由** reads already saved Rule Router settings. Edit the endpoint, model, key or any rule directly in the panel. Enable a rule and write when it should be included. You can add links to entries within the same book. For a new model, use an OpenAI-compatible chat endpoint.
- **语义检索** automatically lists the books available in Tavern. Local search needs no API when intent rewriting is off. Rerank orders candidates by relevance using dedicated rerank services only. Decision judges relevance and scene fit. Hybrid uses both. Rule routing, Decision and intent rewriting each accept an OpenAI-compatible base URL or a full /chat/completions URL.
- **本轮记录** shows the latest decision and retrieval results inside LoreRouter. Semantic hits enter the native World Info scan with their original positions, depths, roles and outlets. Native budget, groups and timing still apply.
- **使用说明** has detailed instructions, examples and the most recent two update notes.

## v0.1.5

- The guide introduces Rerank before the Xingchen configuration.
- Editing a worldbook entry invalidates stale swipe results.
- Rerank is limited to three concurrent batches sharing one stage deadline, without reducing the number of candidates.

## v0.1.4

- Removed chat-model scoring from Rerank and made panel backgrounds readable under frosted-glass themes.

- Semantic search adds opt-in OpenAI-compatible Embeddings (including SiliconFlow) and an Embeddings + Rerank mode. Scoped candidate summaries are cached as vectors in memory; rule routing is unchanged.

- Rerank has a dedicated iFlytek Xingchen MaaS protocol, using the published service URL, model ID and API key. Supports v2, legacy v1, and complete rerank endpoints.

- Semantic retrieval only considers books active in the current chat and never adds inactive entries to the native scan.
- The display name is now LoreRouter语义世界书 in the extension and extension manager.

## v0.1.3

LoreRouter opens as a standalone panel that you can dismiss by tapping outside it. Decision now uses one API key and keeps the first usable key when upgrading. Rule routing, Rerank, Decision and intent rewriting all support OpenAI-compatible chat endpoints.

## v0.1.2

The Extensions and wand entries share a four-tab panel. Rule Router settings are prefilled automatically and remain editable. World Info books are discovered automatically, and semantic hits keep their native placement. Generation results now appear inside the panel.

Run npm test with Node.js 18 or newer. The checked-in ui/preview.html is a demo served from a local HTTP server.

Semantic retrieval is based on [lena13144's LoreSense](https://github.com/lena13144/st-loresense), with its MIT notice retained. [Awene's Rule Router](https://github.com/Awene/cultivation-rule-router) inspired the independently implemented routing feature.
