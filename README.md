# bankr launch radar

A live feed of new launches on Bankr, read from the public launch index through `@bankr/launch-sdk`.
No indexer, no RPC, no API key, no wallet. Optional Telegram alerts.

```sh
npm install
CHAINS=robinhood,base npm start
```

PowerShell:

```powershell
npm install
$env:CHAINS="robinhood,base"; npm start
```

Telegram: set `TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHAT_ID` as well.

| env | default | what |
|---|---|---|
| `CHAINS` | `base` | any of `base, robinhood, arbitrum, arc, ethereum, bnb` |
| `POLL_SECONDS` | `30` | how often to ask the index |
| `LOOKBACK_MIN` | `60` | on start, show launches from the last N minutes |
| `MIN_MCAP_USD` | `0` | only alert above this market cap |
| `INCLUDE_HIDDEN` | off | `1` to include launches moderation hid from the listing |

## Two things a naive poller gets wrong

Both are covered by `npm test`, which runs the radar against a fake index offline.

**1. Launches reach the index after they deploy.** A launch deployed at 12:00 can first show up in `GET /launches`
at 12:03. A poller that asks for "deployed after the newest launch I have" skips it for good. The radar re-reads a
15 minute window on every poll and de-duplicates by `chain:token`.

**2. A page can be `incomplete`.** When a chain's index is behind, the page leaves that chain's launches out and says
so. `allLaunches` throws `INDEX_UNAVAILABLE` unless you pass `onIncomplete`. The radar takes the rows it got but does
not move its watermark for that chain, so the launches that were missing are picked up once the index catches up.

## Notes from building it

- `market.marketCapUsd` is `null` until a launch trades on a quote Bankr prices, so a fresh launch reads "no price yet".
  `MIN_MCAP_USD` above 0 drops those.
- `launchpadStats` defaults to `visibility: "all"` while `launches` defaults to `"listed"`, so a pad's launch count can
  be higher than the number of its launches you see in the list.
- On Ethereum and BNB Chain every launch is hidden from the listing (per the SDK README), so use `INCLUDE_HIDDEN=1`
  there or the feed stays empty.
