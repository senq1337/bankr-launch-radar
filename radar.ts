/**
 * bankr launch radar: a live feed of new launches from Bankr's public launch index.
 * No indexer, no RPC, no API key, no wallet. Optional Telegram alerts.
 *
 *   npm install
 *   CHAINS=robinhood,base npm start
 *   TELEGRAM_BOT_TOKEN=... TELEGRAM_CHAT_ID=... CHAINS=robinhood npm start
 *
 * Env:
 *   CHAINS          comma list of launch-sdk chains (base, robinhood, arbitrum, arc, ethereum, bnb). Default base.
 *   POLL_SECONDS    how often to ask the index. Default 30.
 *   LOOKBACK_MIN    on start, show launches from the last N minutes. Default 60.
 *   MIN_MCAP_USD    only alert above this market cap (launches with no price yet still pass when 0). Default 0.
 *   INCLUDE_HIDDEN  "1" to include launches moderation hid from the listing. Default off.
 */
import {
  createBankrApi,
  type BankrApi,
  type IndexedLaunch,
  type LaunchChain,
} from "@bankr/launch-sdk";

// How far back each poll re-reads past the newest launch already seen. The index can
// take a while to pick up a launch, so a launch deployed at 12:00 may first appear in
// the list at 12:03. A poll that only asks for "after the newest one I have" would skip
// it forever. Re-reading a window and de-duplicating by chain:token catches it.
const OVERLAP_MS = 15 * 60_000;

export interface RadarOptions {
  chains: LaunchChain[];
  lookbackMs: number;
  minMcapUsd: number;
  includeHidden: boolean;
  now?: () => number;
}

export interface Radar {
  /** One pass over every chain. Returns the launches that are new since the last pass. */
  poll(): Promise<IndexedLaunch[]>;
}

export function createRadar(api: BankrApi, o: RadarOptions): Radar {
  const now = o.now ?? Date.now;
  const seen = new Set<string>();
  // Per chain: the newest deployedAt we have shown. Starts at now - lookback.
  const watermark = new Map<LaunchChain, number>();
  for (const c of o.chains) watermark.set(c, now() - o.lookbackMs);

  async function pollChain(chain: LaunchChain): Promise<IndexedLaunch[]> {
    const from = (watermark.get(chain) ?? now()) - OVERLAP_MS;
    let behind = false;
    const fresh: IndexedLaunch[] = [];
    let newest = watermark.get(chain) ?? 0;

    for await (const l of api.allLaunches(
      {
        chain,
        deployedAfter: new Date(from),
        visibility: o.includeHidden ? "all" : "listed",
      },
      {
        max: 500,
        // The index for this chain is behind and the page leaves launches out. Take what
        // is there, but do not move the watermark: the missing ones are older than the
        // newest row we got, and moving past them would skip them for good.
        onIncomplete: () => {
          behind = true;
        },
      },
    )) {
      const key = `${l.chain}:${l.tokenAddress.toLowerCase()}`;
      const t = Date.parse(l.deployedAt);
      if (t > newest) newest = t;
      if (seen.has(key)) continue;
      seen.add(key);
      const mcap = l.market.marketCapUsd;
      if (o.minMcapUsd > 0 && (mcap === null || mcap < o.minMcapUsd)) continue;
      fresh.push(l);
    }
    if (!behind) watermark.set(chain, newest);
    else console.warn(`[${chain}] index is behind, will re-read this window next poll`);
    // Oldest first, so a feed reads in order.
    return fresh.sort((a, b) => Date.parse(a.deployedAt) - Date.parse(b.deployedAt));
  }

  return {
    async poll() {
      const out: IndexedLaunch[] = [];
      for (const chain of o.chains) {
        try {
          out.push(...(await pollChain(chain)));
        } catch (e) {
          // One chain failing (429, timeout) should not kill the feed for the others.
          // The SDK wraps network and HTTP failures in a generic API_ERROR; the real reason
          // (DNS, timeout, connection reset, HTTP status) is on `cause`, so print that too.
          const err = e as Error & { code?: string; cause?: unknown };
          const c = err.cause as (Error & { code?: string; cause?: { code?: string; message?: string } }) | undefined;
          const why = c ? ` <- ${c.message}${c.cause ? ` (${c.cause.code ?? c.cause.message})` : c.code ? ` (${c.code})` : ""}` : "";
          console.error(`[${chain}] poll failed: ${err.code ?? ""} ${err.message}${why}`);
        }
      }
      return out;
    },
  };
}

const usd = (n: number | null) =>
  n === null ? "no price yet" : n >= 1e6 ? `$${(n / 1e6).toFixed(2)}M` : `$${Math.round(n).toLocaleString("en-US")}`;

export function formatLaunch(l: IndexedLaunch): string {
  const pad = l.launchpadId ? ` pad ${l.launchpadId}` : "";
  const who = l.builder ? ` by ${l.builder}` : "";
  return [
    `${l.chain} | $${l.symbol ?? "?"} ${l.name ?? ""}`.trim(),
    `${l.provider}${pad}${who} | mcap ${usd(l.market.marketCapUsd)} | vol24h ${usd(l.market.volume24hUsd)}`,
    `token ${l.tokenAddress} | launcher ${l.launcher}`,
    `deployed ${l.deployedAt}`,
  ].join("\n");
}

async function sendTelegram(text: string): Promise<void> {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  const chat = process.env.TELEGRAM_CHAT_ID;
  if (!token || !chat) return;
  const r = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ chat_id: chat, text, disable_web_page_preview: true }),
  });
  if (!r.ok) console.error(`telegram ${r.status}: ${await r.text()}`);
}

async function main(): Promise<void> {
  const chains = (process.env.CHAINS ?? "base").split(",").map((s) => s.trim()) as LaunchChain[];
  const pollMs = Number(process.env.POLL_SECONDS ?? 30) * 1000;
  const radar = createRadar(createBankrApi(), {
    chains,
    lookbackMs: Number(process.env.LOOKBACK_MIN ?? 60) * 60_000,
    minMcapUsd: Number(process.env.MIN_MCAP_USD ?? 0),
    includeHidden: process.env.INCLUDE_HIDDEN === "1",
  });
  console.log(`watching ${chains.join(", ")} every ${pollMs / 1000}s`);
  for (;;) {
    for (const l of await radar.poll()) {
      const msg = formatLaunch(l);
      console.log(`\n${msg}`);
      await sendTelegram(msg).catch((e) => console.error(`telegram: ${e.message}`));
    }
    await new Promise((r) => setTimeout(r, pollMs));
  }
}

// Run only when executed directly, so the test can import createRadar.
if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith("radar.ts")) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
