# LoreRouter

LoreRouter combines semantic World Info retrieval and condition-based routing in one TauriTavern and SillyTavern extension. The router handles configured native entries and their links. Semantic retrieval handles the remaining entries and locally imported books.

## Install

In TauriTavern or SillyTavern, open **Extensions → Install Extension**. Paste the URL and use the `main` branch. TauriTavern 2.5.x is recommended.

```text
https://github.com/kaelisvespera/ST-LoreRouter.git
```

Open **Extensions → LoreRouter** and read **使用说明** to get started. The drawer also appears in Menu Cleaner's Extensions layout.

LoreRouter can read Rule Router settings saved in the same Tavern instance. Pause the previous LoreSense and Rule Router extensions before using LoreRouter. In **规则路由**, switch on routing and check your rules. If you are starting fresh, set up an OpenAI-compatible API, add a native World Info entry and write when it should be included. Configuration from another instance can be imported as a Rule Router JSON export. Enter the API key separately for file imports.

An approved green entry skips keyword matching and its own random activation check. Native placement, disabled state, inclusion groups, timing and token budgets still apply. The panel shows the router's decision for the current turn. Model errors leave native scanning and semantic retrieval available for that turn.

## v0.1.1

The settings panel now includes a short guide and opens the model and rule forms when you need them. LoreRouter can read the previous Rule Router configuration and uses a standard extension drawer that Menu Cleaner recognizes.

## v0.1.0

One extension for semantic retrieval, context-based rules, same-book associations, legacy config import and current-turn decisions.

Run `npm test` with Node.js 18 or newer. The checked-in `ui/preview.html` is a standalone demo served from a local HTTP server.

Semantic retrieval is based on [lena13144's LoreSense](https://github.com/lena13144/st-loresense), with its MIT notice retained. [Awene's Rule Router](https://github.com/Awene/cultivation-rule-router) inspired the independently implemented routing feature.
