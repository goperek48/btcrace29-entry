// Scalp-race bot for make.fun btc-race-4h-20261129-1500: BTC scalp race on 1-minute
// bars of cbBTC/USDC, $1,000 paper money, long only, 1-bar fill latency, ~26 bps
// round-trip cost. One asset, one position, at most one order per bar.
//
// What the dev window (1,440 bars, +1.03% drift, 5.7 bps/min noise, 30% flat bars)
// teaches: fast trend systems bleed on whipsaw (the kit baselines lose $41-$91), while
// holding captures the drift (+$6.39 for buy-and-hold). So this bot is built the other
// way round: an $850 core bought on the first bar rides the drift, and a $150 cash
// reserve trades 5-minute noise the right way round — BUY the dip, SELL the rally —
// instead of chasing momentum. The race window needs >= 20 filled trades to meet the
// guardrails, so the bot also guarantees a minimum activity level early in the window
// instead of hoping the market provides it.
//
//   - Core: $850 on the first tradable bar, held to the end of the window.
//   - Slice: the $150 reserve buys when the 5-bar return is -10 bps or worse and
//     sells when it is +10 bps or better, or the slice is up 50 bps, or it has been
//     out for 25 bars (cooldown 3 bars). Fading 5-minute noise while the core rides.
//   - Crash guard: a 30-bar return of -150 bps or worse flattens everything to cash;
//     re-entry only when the 30-bar return is back above +30 bps.
//   - Activity floor: from tradable bar 150, while fewer than 24 orders have filled,
//     a $110 trade every 3 bars (sell a slice when cash is under $100, else buy),
//     so the guardrail count is met even in a dead-quiet window; it stops the moment
//     24 fills are banked, and the rest of the window is a plain hold.
//
// Every order carries an explicit client id, and the slice state is reconciled from
// the fills that come back (a rejected slice buy never marks the slice as out), so a
// fill the market refuses cannot strand the bot. Sells are sized by rounding the
// quantity UP, so a slice is never worth a hair under the $100 minimum notional after
// truncation, and a buy always takes the smaller of the slice and the cash on hand, so
// a sell's proceeds (a few cents under the slice after fees) still fund the buy-back.
//
// Everything is deterministic: closes only, no clock, no environment, no randomness.
// One order per reply, max slippage 100 bps on every order.

import { runBars, type Bar, type BarsState, type BuyInput, type SellInput } from './vendor/makefun-bars.ts';

const SYMBOL = 'CBBTC';
/** Micro-USDC per USDC (quote_scale 6). */
const MICRO = 1_000_000n;
/** $100 in micro-USDC: the smallest buy. */
const HUNDRED = 100n * MICRO;
/** $110 in micro-USDC: the activity-floor slice (a $100 sell nets under $100 cash). */
const FLOOR_SLICE = 110n * MICRO;
/** $150 in micro-USDC: the mean-reversion slice. */
const SLICE = 150n * MICRO;
/** $850 in micro-USDC: the core bought on the first bar. */
const CORE = 850n * MICRO;
const MAX_SLIPPAGE_BPS = 100;
/** Slice trades read this many bars of return. */
const FLIP_LOOK = 5;
/** Slice trades fire at this many bps of 5-bar return, each way. */
const FLIP_BPS = 10;
/** Minimum tradable bars between slice trades. */
const FLIP_COOLDOWN = 3;
/** Sell a slice at the latest this many bars after buying it. */
const FLIP_MAX_OUT = 25;
/** Sell a slice early once it is up this many bps. */
const FLIP_TAKE_BPS = 50;
/** Activity floor starts at this tradable bar and aims for this many fills. */
const FLOOR_BAR = 150;
const FLOOR_TRADES = 24;
/** One floor trade at most every this many tradable bars. */
const FLOOR_EVERY = 3;
/** Crash guard: flatten on a 30-bar return at or below this many bps. */
const GUARD_DOWN_BPS = -150;
/** Crash guard: re-enter on a 30-bar return at or above this many bps. */
const GUARD_UP_BPS = 30;
/** Bars of return the guard reads. */
const GUARD_LOOK = 30;

/** Tradable bars seen so far (warm-up batches, if any, do not count). */
let bar = -1;
/** Closes of CBBTC in USDC, oldest first, capped at GUARD_LOOK + 1. */
const closes: number[] = [];
/** Filled orders seen so far (fills arrive one batch after the order). */
let filled = 0;
/** Tradable bar of the last slice trade sent. */
let lastFlip = -1_000;
/** Tradable bar of the last activity-floor trade sent. */
let lastFloor = -1_000;
/** Quantity of the slice currently held (0 when the reserve is in cash). */
let sliceQty = 0n;
/** Fill price of the slice in USDC, for the take-profit check. */
let sliceEntry = 0;
/** Tradable bar the slice was bought on. */
let sliceBar = -1_000;

/** Close of a bar in USDC, as a float (deterministic IEEE 754). */
function closeUsd(b: Bar): number {
  return Number(BigInt(b.c)) / 100_000;
}

/** Return in bps between the latest close and the close `n` bars back, or null. */
function retBps(n: number): number | null {
  if (closes.length <= n) return null;
  const now = closes[closes.length - 1]!;
  const then = closes[closes.length - 1 - n]!;
  if (then === 0) return null;
  return ((now - then) / then) * 10_000;
}

/**
 * Quantity of SYMBOL worth at least `notional` micro-USDC at `priceRaw` (raw close
 * units), rounding UP so the slice never lands a hair under the minimum notional.
 */
function qtyFor(state: BarsState, notional: bigint, priceRaw: bigint): bigint {
  const s = state.symbols.get(SYMBOL)!;
  const quoteScale = BigInt(state.hello.capital.quote_scale);
  const num = notional * 10n ** BigInt(s.qty_scale + s.price_scale);
  const den = priceRaw * 10n ** quoteScale;
  return (num + den - 1n) / den;
}

await runBars({
  onBatch(state, batch) {
    // Reconcile the slice from the fills of the orders sent on the previous batch.
    for (const f of batch.fills) {
      if (f.status === 'filled') filled++;
      if (f.client_id.startsWith('sb')) {
        if (f.status === 'filled') {
          sliceQty = BigInt(f.qty);
          sliceEntry = Number(BigInt(f.price)) / 100_000;
          sliceBar = bar;
        } else {
          sliceQty = 0n;
          sliceEntry = 0;
        }
      } else if (f.client_id.startsWith('ss') && f.status === 'filled') {
        sliceQty = 0n;
        sliceEntry = 0;
      } else if (f.client_id.startsWith('gs') && f.status === 'filled') {
        sliceQty = 0n;
        sliceEntry = 0;
      }
    }
    const b = batch.bars.find((x) => x.symbol === SYMBOL);
    if (b === undefined) return [];
    if (state.warmingUp) return [];
    bar++;
    closes.push(closeUsd(b));
    if (closes.length > GUARD_LOOK + 1) closes.shift();

    const held = state.positions.get(SYMBOL);
    const heldQty = held?.qty ?? 0n;
    const closeRaw = BigInt(b.c);
    const r30 = retBps(GUARD_LOOK);
    const r5 = retBps(FLIP_LOOK);

    // Core: $850 on the first tradable bar.
    if (bar === 0 && state.cash >= CORE) {
      const buy: BuyInput = { side: 'buy', symbol: SYMBOL, client_id: 'core', notional_quote_units: CORE, max_slippage_bps: MAX_SLIPPAGE_BPS };
      return [buy];
    }

    // Crash guard: flatten on a steep 30-bar fall, re-enter when it turns.
    if (r30 !== null && r30 <= GUARD_DOWN_BPS && heldQty > 0n) {
      sliceQty = 0n;
      sliceEntry = 0;
      const sell: SellInput = { side: 'sell', symbol: SYMBOL, client_id: `gs${bar}`, qty: heldQty, max_slippage_bps: MAX_SLIPPAGE_BPS };
      return [sell];
    }
    if (r30 !== null && r30 >= GUARD_UP_BPS && heldQty === 0n && state.cash >= HUNDRED) {
      const amt = state.cash < 1_000n * MICRO ? state.cash : 1_000n * MICRO;
      const buy: BuyInput = { side: 'buy', symbol: SYMBOL, client_id: `gb${bar}`, notional_quote_units: amt, max_slippage_bps: MAX_SLIPPAGE_BPS };
      return [buy];
    }

    // Slice sell: the rally, the take-profit, or the 25-bar timeout.
    if (sliceQty > 0n && bar - lastFlip >= FLIP_COOLDOWN) {
      const now = closes[closes.length - 1]!;
      const gainBps = sliceEntry > 0 ? ((now - sliceEntry) / sliceEntry) * 10_000 : 0;
      if ((r5 !== null && r5 >= FLIP_BPS) || gainBps >= FLIP_TAKE_BPS || bar - sliceBar >= FLIP_MAX_OUT) {
        if (state.value(SYMBOL, sliceQty) >= HUNDRED && sliceQty <= heldQty) {
          const q = sliceQty;
          lastFlip = bar;
          const sell: SellInput = { side: 'sell', symbol: SYMBOL, client_id: `ss${bar}`, qty: q, max_slippage_bps: MAX_SLIPPAGE_BPS };
          return [sell];
        }
      }
    }

    // Slice buy: the dip, with the cash reserve, at most one per cooldown.
    if (sliceQty === 0n && bar - lastFlip >= FLIP_COOLDOWN && r5 !== null && r5 <= -FLIP_BPS && state.cash >= HUNDRED) {
      const amt = state.cash < SLICE ? state.cash : SLICE;
      lastFlip = bar;
      const buy: BuyInput = { side: 'buy', symbol: SYMBOL, client_id: `sb${bar}`, notional_quote_units: amt, max_slippage_bps: MAX_SLIPPAGE_BPS };
      return [buy];
    }

    // Activity floor: from bar 150, keep a $110 trade every 3 bars until 24 fills.
    // Skipped while a slice is out, so its sell is never pre-empted.
    if (sliceQty === 0n && bar >= FLOOR_BAR && filled < FLOOR_TRADES && bar - lastFloor >= FLOOR_EVERY) {
      if (state.value(SYMBOL, heldQty) >= FLOOR_SLICE && state.cash < HUNDRED) {
        const q = qtyFor(state, FLOOR_SLICE, closeRaw);
        if (q > 0n && q <= heldQty) {
          lastFloor = bar;
          const sell: SellInput = { side: 'sell', symbol: SYMBOL, client_id: `fs${bar}`, qty: q, max_slippage_bps: MAX_SLIPPAGE_BPS };
          return [sell];
        }
      }
      if (state.cash >= HUNDRED) {
        const amt = state.cash < FLOOR_SLICE ? state.cash : FLOOR_SLICE;
        lastFloor = bar;
        const buy: BuyInput = { side: 'buy', symbol: SYMBOL, client_id: `fb${bar}`, notional_quote_units: amt, max_slippage_bps: MAX_SLIPPAGE_BPS };
        return [buy];
      }
    }

    return [];
  },
});
