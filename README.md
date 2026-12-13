# Pump.fun 6h Free Paper Replay — Launch Sniper

[![make.fun](https://make.fun/badge/u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750)
[![make.fun](https://make.fun/badge/u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750/Ainzold88/pump-fun-free-replay/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750)
[![make.fun](https://make.fun/badge/u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750/Ainzold88/pump-fun-free-replay/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750)

A deterministic paper-trading bot for the make.fun `pumpfun-replay` template
(`pumpfun-forward-6h`, ranked by net PnL). It trades 10 SOL of paper money on a
live 6-hour Pump.fun replay. No real funds are traded.

## Strategy

Launch sniper with pyramid adds and a probe floor:

- **Snipe only young, already-alive launches.** A first buy is decided only in a
  coin's first 3 slots, and only when the opening tape shows 3+ real trades, 1–2
  distinct non-creator buyers, 1–30 SOL of real reserve, and a creator who has
  not sold yet.
- **Start small, pyramid the winners.** First buy 0.05 SOL, then up to two
  0.10 SOL adds, each only once the price has stepped 3% above the previous buy.
- **Exit on the first of:** +50% take-profit, −8% stop-loss, a −15% trailing stop
  once the position is up 5%, a 60-slot hold limit, or the creator selling after
  entry.
- **Probe floor.** Once the window is under way, if fewer than 20 coins have
  completed a round trip, the bot opens one 0.012 SOL probe at a time on a
  liquid, recently active curve and closes it on the next batch — cheap
  insurance for the 20-coin round-trip guardrail (max drawdown ≤ 50%).
- **Fully deterministic.** No clock, no environment reads, no unseeded
  randomness; the two graded executions produce byte-identical action logs.

## Run

```sh
node main.ts
```

The grader runs it as `node /bot/main.ts` (Node 22.18+ runs the TypeScript
as-is; no build, no install). `vendor/makefun-bot.ts` is the kit's SDK shim,
vendored unchanged.

## Local test

The kit's offline simulator (a re-implementation of the replay's market model)
runs the strategy on the frozen dev window:

```sh
node tools/sim.ts --kit <path-to-unpacked-kit>
```

Docker is not installed on this machine, so `grade-local --driver docker` is
unavailable; use `--driver process` instead if needed.

Entered on [make.fun](https://make.fun/?ref=0wy36rh6&utm_source=github&utm_medium=referral&utm_campaign=bounty-entry)
