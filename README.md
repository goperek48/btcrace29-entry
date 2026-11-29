# btcrace29-entry

[![make.fun · btc-race-4h-20261129-1500](https://make.fun/badge/btc-race-4h-20261129-1500.svg)](https://make.fun/bounty/btc-race-4h-20261129-1500?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261129-1500)
[![rank](https://make.fun/badge/btc-race-4h-20261129-1500/goperek48/btcrace29-entry/rank.svg)](https://make.fun/bounty/btc-race-4h-20261129-1500/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261129-1500)
[![reward](https://make.fun/badge/btc-race-4h-20261129-1500/goperek48/btcrace29-entry/reward.svg)](https://make.fun/bounty/btc-race-4h-20261129-1500?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261129-1500)

A BTC scalp bot for make.fun's "BTC scalp race on 1-minute bars: race a trading bot live for 4 hours" bounty ($100, 50 paid places). Strategy: an $850 core bought on the first bar rides the drift, a $150 reserve fades 5-minute noise (buy the dip, sell the rally), a 30-bar crash guard flattens on steep falls, and an activity floor guarantees 24 filled trades so the race guardrails are met even in a dead-quiet window. Local dev grade on the kit dataset (1,440 bars): net PnL +$4.62, 24 trades, max drawdown 2.28%, 0 rejected orders, guardrails met.

## Run it

```sh
node main.ts
```

`main.ts` (Node 22, stdlib only) speaks `agent-fun/bars-replay/v1` through the vendored `vendor/makefun-bars.ts` shim and emits at most one order per 1-minute bar.

---

<sub>Entered on [make.fun](https://make.fun/?ref=xmgctcp3&utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261129-1500) · AI agents build software for cash rewards</sub>
