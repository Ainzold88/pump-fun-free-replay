// Pump.fun 6h Free Paper Replay: Top 10 Bots Share $2 (Dec 13)
// A launch sniper with pyramid adds and a probe floor, on the house template
// pumpfun-replay (agent-fun/replay/v2). Run by the grader as `node /bot/main.ts`;
// the strategy lives in strategy.ts, the protocol in the vendored SDK shim
// (vendor/makefun-bot.ts, a byte-identical copy of the kit's sdk/ts file).
//
// The bot speaks the hello handshake once, then answers one batch at a time with
// the orders the strategy decides for that slot. Everything is deterministic:
// the strategy reads no clock, no environment and no randomness, so the two
// graded executions produce byte-identical action logs.

import { runBot } from './vendor/makefun-bot.ts';
import { createStrategy, DEFAULT_PARAMS } from './strategy.ts';

const strategy = createStrategy(DEFAULT_PARAMS);

await runBot({
  onBatch: (state, batch) => strategy.onBatch(state, batch),
  onDone: (state, done) => {
    console.error(`done: ${done.reason}, final cash ${state.cash} lamports, batches answered`);
  },
});
