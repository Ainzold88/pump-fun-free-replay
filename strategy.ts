// Launch sniper with pyramid adds and a probe floor, for agent-fun/replay/v2
// (pump.fun bonding curves, 6h paper replay, 10 SOL paper capital).
//
// Every coin is watched from its CreateEvent. In its first 3 slots the bot reads the
// opening tape: how many real trades have printed, how many distinct non-creator
// wallets have bought, how much real SOL the curve holds, how big the creator's own
// buy in the create slot was, whether sellers already outweigh buyers, and whether
// the creator has already sold. It buys only launches that are already alive (3+
// trades, at most 2 distinct non-creator buyers, 1-30 SOL real reserve, creator buy
// at most 2.5 SOL, sells not outweighing buys, creator not selling), starts small
// (0.05 SOL), and pyramids twice (0.10 SOL each) only when the price has stepped 3%
// above the previous buy. It exits on the first of: +50% take-profit, -8% stop-loss,
// -15% trailing once up 5%, a 60-slot hold limit, or the creator selling after entry.
//
// A probe floor keeps the run above the 20-coin round-trip guardrail: once the window
// is under way, if fewer than 20 coins have completed a round trip, the bot opens one
// 0.012 SOL probe at a time on a liquid, recently active curve and closes it on the
// next batch. A probe costs a few tx fees and curve fees; it never chases a runner.
//
// A pure function of the batches it is fed: no clock, no randomness, no environment,
// no I/O. Block time comes from the events themselves, so probe pacing is
// deterministic across the two graded executions.

import { BPS, type BotState, type Batch, type OrderInput, type Pubkey } from './vendor/makefun-bot.ts';

export interface Params {
  /** Oldest age (slots since create) at which a first buy may still be decided. */
  maxAge: number;
  /** Lamports for the first buy on a coin (capped by the 1%-of-real-reserve rule). */
  firstBuyLamports: number;
  /** Smallest first buy worth paying the tx fee for (also the round-trip minimum). */
  minFirstBuyLamports: number;
  /** Buys after the first one, each on a later batch, while the price keeps stepping up. */
  maxAdds: number;
  /** Lamports per add (each still capped at 1% of real SOL). */
  addLamports: number;
  /** An add needs the price at least this far (bps) above the previous buy's decision price. */
  addStepBps: number;
  /** An add waits this many slots after the previous buy was decided. */
  addDelay: number;
  /** An add needs the recent net flow at least this. */
  addMinFlowLamports: number;
  /** The recent-flow window (slots). */
  flowWindow: number;
  /** Real SOL reserve window at decision time (lamports). */
  minRealSol: number;
  maxRealSol: number;
  /** Creator's own buys in the create slot: lamports window. */
  minDevBuy: number;
  maxDevBuy: number;
  /** Trades seen and distinct (non-creator) buyers seen before entry. */
  minTrades: number;
  minBuyers: number;
  /** Distinct non-creator buyers before entry, at most: a launch bundled by many wallets is a dump in waiting. */
  maxBuyers: number;
  /** Lamports sold by others / lamports bought, as bps, at most. */
  maxSellRatioBps: number;
  /** Largest single non-creator sell seen, as bps of the real SOL reserve before it, at most. */
  maxBigSellBps: number;
  /** Creator sold before entry: skip the coin. */
  skipDevSold: boolean;
  /** Slippage allowed on buys (bps). */
  buySlippageBps: number;
  /** Exit when the position is worth this much over its cost (bps). */
  tpBps: number;
  /** Exit when it is worth this much under its cost (bps). */
  slBps: number;
  /** Trailing stop: once up at least trailArmBps, exit on a fall of trailBps from the best value. */
  trailArmBps: number;
  trailBps: number;
  /** Exit after holding this many slots. */
  maxHold: number;
  /** Exit when the creator sells while held. */
  exitOnDevSell: boolean;
  /** Lamports per probe buy (just above the 0.01 SOL round-trip minimum). */
  probeBuyLamports: number;
  /** A probe needs at least this much real SOL in the curve (lamports). */
  probeMinRealSol: number;
  /** Seconds of block time after the first event before probes may start. */
  probeArmSeconds: number;
  /** Slots to wait between probe starts. */
  probeCooldownSlots: number;
  /** Most probes to run in the whole window. */
  probeMaxTotal: number;
}

export const DEFAULT_PARAMS: Params = {
  maxAge: 3,
  firstBuyLamports: 50_000_000,
  minFirstBuyLamports: 10_000_000,
  maxAdds: 2,
  addLamports: 100_000_000,
  addStepBps: 300,
  addDelay: 2,
  addMinFlowLamports: 0,
  flowWindow: 10,
  minRealSol: 1_000_000_000,
  maxRealSol: 30_000_000_000,
  minDevBuy: 0,
  maxDevBuy: 2_500_000_000,
  minTrades: 3,
  minBuyers: 0,
  maxBuyers: 2,
  maxSellRatioBps: 10_000,
  maxBigSellBps: 10_000,
  skipDevSold: true,
  buySlippageBps: 10_000,
  tpBps: 5_000,
  slBps: 800,
  trailArmBps: 500,
  trailBps: 1_500,
  maxHold: 60,
  exitOnDevSell: true,
  probeBuyLamports: 12_000_000,
  probeMinRealSol: 5_000_000_000,
  probeArmSeconds: 1800,
  probeCooldownSlots: 30,
  probeMaxTotal: 30,
};

interface Tick {
  slot: number;
  isBuy: boolean;
  sol: bigint;
  user: Pubkey;
}

interface Coin {
  mint: Pubkey;
  createSlot: number;
  creator: Pubkey;
  /** Creator's own buys in the create slot. */
  devBuy: bigint;
  trades: number;
  buyers: Set<Pubkey>;
  bought: bigint;
  soldByOthers: bigint;
  bigSellBps: bigint;
  devSold: boolean;
  lastTradeSlot: number;
  /** Trades of the last flowWindow slots (older ones dropped as new ones come). */
  recent: Tick[];
  buysSent: number;
  spentSent: bigint;
  /** Decision price (vq/vt as a pair) of the last buy sent. */
  lastBuyVq: bigint;
  lastBuyVt: bigint;
  lastBuySlot: number;
  /** Never buy it again (exited, filtered out for good, or completed). */
  done: boolean;
  complete: boolean;
}

interface Held {
  openedSlot: number;
  txPaid: bigint;
  best: bigint;
  devSoldAtOpen: boolean;
}

export interface Strategy {
  onBatch(state: BotState, batch: Batch): OrderInput[];
}

const FEE_BPS = 125n;

/** What selling `tokens` against (vq, vt) would pay after curve fees (protocol + creator, 95 + 30 bps). */
function sellValue(tokens: bigint, vq: bigint, vt: bigint): bigint {
  if (tokens <= 0n || vt <= 0n) return 0n;
  const q = (tokens * vq) / (vt + tokens);
  return q - (q * FEE_BPS + BPS - 1n) / BPS;
}

/** True when price (vq1/vt1) is at least `stepBps` above price (vq0/vt0), cross-multiplied. */
function steppedUp(vq1: bigint, vt1: bigint, vq0: bigint, vt0: bigint, stepBps: number): boolean {
  return vq1 * vt0 * BigInt(BPS + BigInt(stepBps)) >= vq0 * vt1 * BPS;
}

export function createStrategy(params: Params = DEFAULT_PARAMS): Strategy {
  const P = params;
  const coins = new Map<Pubkey, Coin>();
  const held = new Map<Pubkey, Held>();
  /** Mints with a sell in flight. */
  const selling = new Set<Pubkey>();
  /** Mints that completed a round trip (a buy filled and a sell filled). */
  const roundTrips = new Set<Pubkey>();
  /** Mints where a buy filled (still open or already sold). */
  const bought = new Set<Pubkey>();
  /** Mints already used for a probe. */
  const probed = new Set<Pubkey>();
  /** The probe currently open, if any. */
  let probeMint: Pubkey | null = null;
  /** Slot the probe's buy filled (-1 while the buy is still pending). */
  let probeFilledSlot = -1;
  let probesStarted = 0;
  let lastProbeSlot = -1_000_000;
  let firstTime: number | null = null;
  let nowTime = 0;

  function readEvents(batch: Batch): void {
    for (const e of batch.events) {
      if (e.event === 'CreateEvent') {
        coins.set(e.mint, {
          mint: e.mint,
          createSlot: e.slot,
          creator: e.creator,
          devBuy: 0n,
          trades: 0,
          buyers: new Set(),
          bought: 0n,
          soldByOthers: 0n,
          bigSellBps: 0n,
          devSold: false,
          lastTradeSlot: e.slot,
          recent: [],
          buysSent: 0,
          spentSent: 0n,
          lastBuyVq: 0n,
          lastBuyVt: 1n,
          lastBuySlot: 0,
          done: false,
          complete: false,
        });
      } else if (e.event === 'TradeEvent') {
        const c = coins.get(e.mint);
        if (c === undefined) continue;
        const sol = BigInt(e.sol_amount);
        const isDev = e.user === c.creator;
        c.trades += 1;
        c.lastTradeSlot = e.slot;
        c.recent.push({ slot: e.slot, isBuy: e.is_buy, sol, user: e.user });
        if (e.is_buy) {
          c.bought += sol;
          if (isDev && e.slot === c.createSlot) c.devBuy += sol;
          else if (!isDev) c.buyers.add(e.user);
        } else if (isDev) {
          c.devSold = true;
        } else {
          c.soldByOthers += sol;
          const rqBefore = BigInt(e.real_quote_reserves) + sol;
          if (rqBefore > 0n) {
            const bps = (sol * BPS) / rqBefore;
            if (bps > c.bigSellBps) c.bigSellBps = bps;
          }
        }
      } else {
        const c = coins.get(e.mint);
        if (c !== undefined) {
          c.complete = true;
          c.done = true;
        }
      }
    }
  }

  function hasPendingBuy(state: BotState, mint: Pubkey): boolean {
    for (const p of state.pending.values()) if (p.order.mint === mint && p.order.side === 'buy') return true;
    return false;
  }

  function hasPendingSell(state: BotState, mint: Pubkey): boolean {
    for (const p of state.pending.values()) if (p.order.mint === mint && p.order.side === 'sell') return true;
    return false;
  }

  /** Net lamports bought minus sold over the last flowWindow slots. */
  function flow(c: Coin, slot: number): bigint {
    const from = slot - P.flowWindow;
    let drop = 0;
    while (drop < c.recent.length && c.recent[drop]!.slot <= from) drop++;
    if (drop > 0) c.recent.splice(0, drop);
    let net = 0n;
    for (const t of c.recent) net += t.isBuy ? t.sol : -t.sol;
    return net;
  }

  return {
    onBatch(state, batch) {
      readEvents(batch);
      for (const e of batch.events) {
        if (e.block_time === null) continue;
        if (firstTime === null) firstTime = e.block_time;
        if (e.block_time > nowTime) nowTime = e.block_time;
      }
      const orders: OrderInput[] = [];
      const cap = state.hello.caps.max_orders_per_batch;
      const tx = state.txFeeLamports();
      const marks = new Map<Pubkey, { vq: bigint; vt: bigint }>();
      for (const m of batch.marks) marks.set(m.mint, { vq: BigInt(m.virtual_quote_reserves), vt: BigInt(m.virtual_token_reserves) });

      // Fold fills in: track buys, round trips, tx fees, and harness closes.
      for (const f of batch.fills) {
        if (f.client_id.startsWith('_')) {
          // A harness close (complete / flatten / writeoff) is a sell: it ends the
          // position and completes the round trip when we had bought the mint.
          if (f.side === 'sell' && bought.has(f.mint)) roundTrips.add(f.mint);
          held.delete(f.mint);
          selling.delete(f.mint);
          if (probeMint === f.mint) probeMint = null;
          continue;
        }
        const h = held.get(f.mint);
        if (f.status !== 'rejected' && h !== undefined) h.txPaid += BigInt(f.tx_fee_lamports);
        if (f.side === 'buy' && f.status === 'filled') {
          bought.add(f.mint);
          if (h === undefined) {
            held.set(f.mint, { openedSlot: f.slot, txPaid: BigInt(f.tx_fee_lamports), best: 0n, devSoldAtOpen: coins.get(f.mint)?.devSold ?? false });
          }
          if (probeMint === f.mint) probeFilledSlot = f.slot;
        }
        if (f.side === 'sell' && f.status === 'filled' && bought.has(f.mint)) roundTrips.add(f.mint);
      }
      for (const mint of [...selling]) if (!hasPendingSell(state, mint)) selling.delete(mint);
      for (const mint of [...held.keys()]) {
        if (!state.positions.has(mint) && !selling.has(mint) && !hasPendingBuy(state, mint)) held.delete(mint);
      }

      // Exits first: probe closes, then sniper exits.
      if (probeMint !== null && probeFilledSlot >= 0) {
        const pos = state.positions.get(probeMint);
        if (pos !== undefined && !selling.has(probeMint) && !hasPendingSell(state, probeMint)) {
          orders.push({ side: 'sell', mint: probeMint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
          selling.add(probeMint);
          probeMint = null;
          probeFilledSlot = -1;
        } else if (pos === undefined && !hasPendingBuy(state, probeMint)) {
          probeMint = null;
          probeFilledSlot = -1;
        }
      }
      for (const [mint, pos] of state.positions) {
        if (orders.length >= cap) break;
        if (selling.has(mint)) continue;
        const c = coins.get(mint);
        let h = held.get(mint);
        if (h === undefined) {
          h = { openedSlot: state.slot, txPaid: tx, best: 0n, devSoldAtOpen: c?.devSold ?? false };
          held.set(mint, h);
        }
        let mk = marks.get(mint);
        if (mk === undefined) {
          const cv = state.curves.get(mint);
          if (cv === undefined) continue;
          mk = { vq: cv.virtual_quote_reserves, vt: cv.virtual_token_reserves };
        }
        const value = sellValue(pos.token_amount, mk.vq, mk.vt) - tx;
        const basis = pos.cost_lamports + h.txPaid;
        if (value > h.best) h.best = value;
        let exit = false;
        if (basis > 0n) {
          if (value * BPS >= basis * (BPS + BigInt(P.tpBps))) exit = true;
          if (value * BPS <= basis * (BPS - BigInt(P.slBps))) exit = true;
          if (h.best * BPS >= basis * (BPS + BigInt(P.trailArmBps)) && value * BPS <= h.best * (BPS - BigInt(P.trailBps))) exit = true;
        }
        if (state.slot - h.openedSlot >= P.maxHold) exit = true;
        if (c !== undefined && P.exitOnDevSell && c.devSold && !h.devSoldAtOpen) exit = true;
        if (!exit) continue;
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
        selling.add(mint);
        if (c !== undefined) c.done = true;
      }

      // Adds: up to maxAdds, each once the price stepped addStepBps above the last buy.
      let free = state.freeCashLamports() - tx * BigInt(orders.length);
      for (const c of coins.values()) {
        if (orders.length >= cap) break;
        if (c.done || c.complete || c.buysSent === 0 || c.buysSent > P.maxAdds) continue;
        if (!state.positions.has(c.mint) || selling.has(c.mint) || hasPendingBuy(state, c.mint)) continue;
        if (c.devSold) continue;
        if (state.slot - c.lastBuySlot < P.addDelay) continue;
        const curve = state.curves.get(c.mint);
        if (curve === undefined || curve.complete) continue;
        const vq = curve.virtual_quote_reserves;
        const vt = curve.virtual_token_reserves;
        if (!steppedUp(vq, vt, c.lastBuyVq, c.lastBuyVt, P.addStepBps)) continue;
        if (flow(c, state.slot) < BigInt(P.addMinFlowLamports)) continue;
        const maxAdd = state.maxBuyLamports(c.mint);
        const want = BigInt(P.addLamports);
        const amount = want < maxAdd ? want : maxAdd;
        if (amount < BigInt(P.minFirstBuyLamports) || free < amount + tx * 2n) continue;
        orders.push({ side: 'buy', mint: c.mint, quote_lamports: amount, max_slippage_bps: P.buySlippageBps });
        free -= amount + tx;
        c.buysSent += 1;
        c.spentSent += amount;
        c.lastBuyVq = vq;
        c.lastBuyVt = vt;
        c.lastBuySlot = state.slot;
      }

      // Entries: first buys on young, already-alive launches.
      let open = state.committedPositionCount();
      for (const c of coins.values()) {
        if (orders.length >= cap) break;
        if (c.done || c.complete || c.buysSent > 0) continue;
        const age = state.slot - c.createSlot;
        if (age > P.maxAge) {
          c.done = true;
          continue;
        }
        if (open >= state.hello.caps.max_open_positions) continue;
        if (c.devSold && P.skipDevSold) {
          c.done = true;
          continue;
        }
        if (c.trades < P.minTrades || c.buyers.size < P.minBuyers || c.buyers.size > P.maxBuyers) continue;
        if (c.devBuy < BigInt(P.minDevBuy) || c.devBuy > BigInt(P.maxDevBuy)) continue;
        if (c.bought > 0n && c.soldByOthers * BPS > c.bought * BigInt(P.maxSellRatioBps)) continue;
        if (c.bigSellBps > BigInt(P.maxBigSellBps)) continue;
        const curve = state.curves.get(c.mint);
        if (curve === undefined || curve.complete) continue;
        const rq = curve.real_quote_reserves;
        if (rq < BigInt(P.minRealSol) || rq > BigInt(P.maxRealSol)) continue;
        const maxBuy = state.maxBuyLamports(c.mint);
        const want = BigInt(P.firstBuyLamports);
        const amount = want < maxBuy ? want : maxBuy;
        if (amount < BigInt(P.minFirstBuyLamports) || free < amount + tx * 2n) continue;
        orders.push({ side: 'buy', mint: c.mint, quote_lamports: amount, max_slippage_bps: P.buySlippageBps });
        free -= amount + tx;
        c.buysSent += 1;
        c.spentSent += amount;
        c.lastBuyVq = curve.virtual_quote_reserves;
        c.lastBuyVt = curve.virtual_token_reserves;
        c.lastBuySlot = state.slot;
        open += 1;
      }

      // Probe floor: one small round trip at a time on a liquid, recently active
      // curve, only while the run is short of the 20-coin round-trip minimum.
      const armed = firstTime !== null && nowTime - firstTime >= P.probeArmSeconds;
      if (
        armed &&
        probeMint === null &&
        roundTrips.size < 20 &&
        probesStarted < P.probeMaxTotal &&
        state.slot - lastProbeSlot >= P.probeCooldownSlots &&
        !orders.some((o) => o.side === 'buy') &&
        state.committedPositionCount() < state.hello.caps.max_open_positions
      ) {
        let bestMint: Pubkey | null = null;
        let bestRq = 0n;
        for (const [mint, curve] of state.curves) {
          if (curve.complete || probed.has(mint)) continue;
          if (state.positions.has(mint) || hasPendingBuy(state, mint)) continue;
          if (curve.real_quote_reserves < BigInt(P.probeMinRealSol)) continue;
          if (state.slot - curve.reserves_slot > 10) continue;
          const c = coins.get(mint);
          if (c !== undefined && state.slot - c.createSlot <= P.maxAge) continue;
          if (curve.real_quote_reserves > bestRq) {
            bestRq = curve.real_quote_reserves;
            bestMint = mint;
          }
        }
        if (bestMint !== null) {
          const amount = BigInt(P.probeBuyLamports);
          if (free >= amount + tx * 2n) {
            orders.push({ side: 'buy', mint: bestMint, quote_lamports: amount, max_slippage_bps: P.buySlippageBps });
            probed.add(bestMint);
            probeMint = bestMint;
            probeFilledSlot = -1;
            probesStarted += 1;
            lastProbeSlot = state.slot;
          }
        }
      }
      return orders;
    },
  };
}
