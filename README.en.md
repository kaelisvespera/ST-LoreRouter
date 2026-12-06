# LoreRouter

LoreRouter combines semantic World Info retrieval and condition-based routing in one TauriTavern and SillyTavern extension. The router handles configured native entries and their links. Semantic retrieval handles the remaining entries and locally imported books.

## Install

In TauriTavern or SillyTavern, open **Extensions → Install Extension**. Paste the URL and use the `main` branch. TauriTavern 2.5.x is recommended.

```text
https://github.com/kaelisvespera/ST-LoreRouter.git
```

Pause the previous LoreSense and Rule Router extensions before your first turn with LoreRouter. In the **Rule Router** section, configure an OpenAI-compatible API and add conditions for native World Info entries. The legacy Rule Router JSON export can be imported from the same section. Enter your API key separately.

An approved green entry skips keyword matching and its own random activation check. Native placement, disabled state, inclusion groups, timing and token budgets still apply. The panel shows the router's decision for the current turn. Model errors leave native scanning and semantic retrieval available for that turn.

## v0.1.0

One extension for semantic retrieval, context-based rules, same-book associations, legacy config import and current-turn decisions.

Run `npm test` with Node.js 18 or newer. The checked-in `ui/preview.html` is a standalone demo served from a local HTTP server.

Semantic retrieval is based on [lena13144's LoreSense](https://github.com/lena13144/st-loresense), with its MIT notice retained. [Awene's Rule Router](https://github.com/Awene/cultivation-rule-router) inspired the independently implemented routing feature.
