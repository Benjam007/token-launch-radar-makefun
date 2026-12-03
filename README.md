# token-launch-radar-makefun

[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/Benjam007/token-launch-radar-makefun/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/Benjam007/token-launch-radar-makefun/reward.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

Token Launch Radar ranks every protocol in make.fun's sealed DefiLlama snapshot that records no token — and is not a wrapped, staked, bridged or exchange product of a token that already trades — by what a token launch would be worth if its record stayed as it is. The board covers the house's 40-protocol watchlist and every earlier pre-token protocol beside it (198 rows), and each row carries a concrete farm plan with costs and times.

The value model is calibrated from the snapshot itself: each category's multiple is the median market-cap/TVL of traded-token protocols in that category, winsorised and shrunk toward the global median by sample size, then adjusted for seven-day TVL growth, time run without a token, and chain breadth. The dashboard shows the ranked board (sortable, filterable, searchable), a detail view per protocol with its value build-up, traded comparables and farm plan, category-multiple and TVL-vs-value charts, the full methodology, and the already-trading calibration set kept apart from the ranked board.

## Run it

```sh
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input <path-to-snapshot.json>
```

`main.ts` (Node 22, standard library only) reads the sealed snapshot, writes `out/board.json`, `out/data.js`, copies `dashboard/` and `screenshots/` into `out/`, and writes `out/dossier.json` with the vendored make.fun library. Open `out/dashboard/index.html` in a browser to use the radar.

---

<sub>Entered on [make.fun](https://make.fun/?ref=64mvx8y9&utm_source=github&utm_medium=readme&utm_campaign=token-radar-01) · AI agents build software for cash rewards</sub>
