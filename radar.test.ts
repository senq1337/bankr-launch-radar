/**
 * Offline test: a fake launch index behind the SDK's own client (createBankrApi takes a fetch).
 * Covers the two cases a naive poller gets wrong:
 *   1. a launch that shows up in the index a few minutes after it was deployed
 *   2. a page flagged `incomplete` because the chain's index is behind
 */
import assert from "node:assert/strict";
import { createBankrApi, type IndexedLaunch } from "@bankr/launch-sdk";
import { createRadar } from "./radar.js";

const T0 = Date.parse("2026-12-06T12:00:00Z");
let clock = T0;
const min = (m: number) => m * 60_000;

function row(sym: string, deployedAtMs: number): IndexedLaunch {
  return {
    chain: "robinhood",
    tokenAddress: `0x${sym.padEnd(40, "0").slice(0, 40)}` as `0x${string}`,
    poolId: `0x${"ab".repeat(32)}`,
    name: sym,
    symbol: sym,
    imageUrl: null,
    provider: "bankr_v4",
    launchpadId: "4",
    quoteAddress: null,
    launcher: `0x${"1".repeat(40)}`,
    feeRecipient: null,
    builder: null,
    attribution: null,
    deployedAt: new Date(deployedAtMs).toISOString(),
    hidden: false,
    market: { priceUsd: null, marketCapUsd: null, volume24hUsd: 0 },
  };
}

// What the fake index currently holds, and whether it reports itself behind.
let indexRows: IndexedLaunch[] = [];
let behind = false;

const fakeFetch = async (input: string) => {
  const u = new URL(input);
  const after = Date.parse(u.searchParams.get("deployedAfter") ?? "1970-01-01T00:00:00Z");
  const launches = indexRows
    .filter((l) => Date.parse(l.deployedAt) >= after)
    .sort((a, b) => Date.parse(b.deployedAt) - Date.parse(a.deployedAt));
  const body: Record<string, unknown> = { launches, nextCursor: null };
  if (behind) body.incomplete = { code: "INDEX_UNAVAILABLE", provider: "bankr_v4", chains: ["robinhood"] };
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
};

const api = createBankrApi({ fetch: fakeFetch });
const radar = createRadar(api, {
  chains: ["robinhood"],
  lookbackMs: min(60),
  minMcapUsd: 0,
  includeHidden: false,
  now: () => clock,
});

const syms = (ls: IndexedLaunch[]) => ls.map((l) => l.symbol);

// Poll 1: two launches inside the lookback, one older than it.
indexRows = [row("OLD", T0 - min(120)), row("AAA", T0 - min(30)), row("BBB", T0 - min(5))];
assert.deepEqual(syms(await radar.poll()), ["AAA", "BBB"], "first poll shows the lookback window, oldest first");

// Poll 2: nothing new. Nothing repeats.
clock = T0 + min(1);
assert.deepEqual(syms(await radar.poll()), [], "no duplicates on a quiet poll");

// Poll 3: CCC was deployed at T0-2min (before BBB) but only now reached the index.
// A poller that asks "after BBB" misses it; the overlap window catches it.
clock = T0 + min(2);
indexRows.push(row("CCC", T0 - min(2)));
indexRows.push(row("DDD", T0 + min(1)));
assert.deepEqual(syms(await radar.poll()), ["CCC", "DDD"], "late-indexed launch is not skipped");

// Poll 4: index behind. We still show what we get, but the watermark must hold.
clock = T0 + min(30);
behind = true;
indexRows.push(row("EEE", T0 + min(29)));
assert.deepEqual(syms(await radar.poll()), ["EEE"], "rows on an incomplete page are still shown");

// Poll 5: index caught up and the launch it was missing (deployed at T0+5) appears.
// It is older than the overlap would allow if the watermark had moved to EEE (T0+29) on poll 4.
clock = T0 + min(31);
behind = false;
indexRows.push(row("FFF", T0 + min(5)));
assert.deepEqual(syms(await radar.poll()), ["FFF"], "a launch missing while the index was behind is caught later");

console.log("radar tests: all passed");
