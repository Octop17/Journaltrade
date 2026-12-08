# Journaltrade
Personal Stock + Forex trading journal. Google Sheets stores the trades, Google Drive stores the setup images, and an Apps Script web app shows the dashboard. This package also has a Node test suite that simulates Sheets, Drive and Yahoo Finance, so you can test everything without a Google account.

## Folder map

```
src/                     The Apps Script project (push this folder)
  Code.gs                Backend: doGet, doPost, api(), CRUD, Drive images, Yahoo Finance proxy, setupJournal()
  Index.html             HTML shell: sidebar / bottom nav, dashboard, journal, trade dialog, lightbox
  Styles.html            CSS (dark theme, radius 10/6/2 px, 44 px controls, light focus ring)
  App.html               Browser JS: state, analytics (TJAnalytics), chart + snapshot, image compression, CRUD client
  appsscript.json        Manifest: V8, web app "execute as me" + "only myself", time zone Asia/Makassar
tests/
  helpers/gas-mocks.js   Fake SpreadsheetApp, DriveApp, UrlFetchApp, Utilities, CacheService, LockService, ...
  helpers/harness.js     Loads Code.gs and the TJAnalytics block of App.html into a Node sandbox
  fixtures/mockup-trades.js  The mockup data: 33 + 3 Forex, 13 + 2 Stock trades (November 2026)
  *.test.js              The test suites (see below)
package.json             npm test
TRADING_JOURNAL_SPEC.md  The technical spec, with build notes on top
DEPLOYMENT.md            Step-by-step setup: Sheet, Apps Script, setupJournal(), Config, web app, clasp
.clasp.json.example      Template for clasp (optional)
```

## Run the tests

Node 22 or newer. No `npm install` is necessary (only built-in Node modules).

```bash
npm test                                         # all suites
node --test tests/simulation.test.js             # one suite
node --test --test-name-pattern="misinput" "tests/**/*.test.js"   # tests whose name matches
```

| Suite | What it checks |
|---|---|
| `setup.test.js` | `setupJournal()`: tabs, exact 20 headers, plain-text columns, Config defaults, snapshot folder, run-again safety, standalone script, `doGet` output, `doPost` JSON |
| `crud.test.js` | CREATE / READ / UPDATE / DELETE, 20 validation rules, derived R and nominal, misinput correction, category move between tabs, formula guard, Date-cell repair, lock, broken header |
| `images.test.js` | Private Drive upload (no `setSharing`), `getImageData`, folder guard, image replacement order, URL images, remove, bad files, clean-up after a failed write |
| `ohlc.test.js` | Ticker → Yahoo symbol, interval/range per timeframe, parsing, H4 aggregation, 500-candle limit, cache, error codes for the manual-upload fallback |
| `analytics.test.js` | KPIs, heatmap hue + opacity, day filter, formats, browser/server parity of R, nominal, rounding and validation |
| `simulation.test.js` | End-to-end through `doPost`: seeds 51 trades with 2 misinputs and 5 images, corrects them, replaces an image, rate-limit fallback, delete, final Sheets/Drive consistency |
| `static.test.js` | Index ↔ App IDs and actions, labels, aria-labels, alt text, aria-pressed, focus ring, manifest |

Expected dashboard numbers (from the mockup):

| | Forex (USD) | Stock (IDR) |
|---|---|---|
| Realized / open | 33 / 3 | 13 / 2 |
| Net PnL | +$1,600.00 (+16.0R) | +Rp 5.000.000 (+10.0R) |
| Win rate | 54.5% (18W / 15L) | 61.5% (8W / 5L) |
| Profit factor | 2.10 | 3.27 |
| Expectancy | +0.48R | +0.77R |
| Best day | Mon, Nov 23 (+$440) | Mon, Nov 9 (+Rp 1.750.000) |

## Deploy (short version; full steps in DEPLOYMENT.md)

1. Make a new Google Sheet. Open **Extensions → Apps Script**.
2. Make the files `Code.gs`, `Index.html`, `Styles.html`, `App.html` and paste the contents from `src/`.
   Turn on **Project Settings → Show "appsscript.json"** and paste `src/appsscript.json`.
3. Run `setupJournal` one time from the editor and accept the permissions.
4. **Deploy → New deployment → Web app**: Execute as **Me**, Who has access **Only myself**.

With clasp: copy `.clasp.json.example` to `.clasp.json`, put in your script ID, then `npx @google/clasp push`.

## Decisions that differ from or add to the spec

The spec is in [`TRADING_JOURNAL_SPEC.md`](TRADING_JOURNAL_SPEC.md). The owner approved "private images" and
"month heatmap" on 2026-12-08.

- **Images are private.** The spec shares each Drive file by link. This build never calls `setSharing()`.
  The app reads the pixels with `getImageData(fileId)` and shows a data URL. `Image_URL` keeps the Drive view
  link (`https://drive.google.com/file/d/{id}/view`), which only you can open.
- **Image replacement order:** the new file is saved first; the old file goes to trash only after the row
  points to the new file. If the save fails, the old image stays. (The spec trashes the old file first.)
- **Journal cards have no thumbnail.** Tap the card to open the image and details in the lightbox.
- **`PnL_R` is always calculated** from Entry, Stop_Loss and Exit_Price: `(Exit − Entry) ÷ |Entry − SL|`, with
  the sign turned for SHORT.
- **`PnL_Nominal`:** a number in the request is stored as sent (for example the real broker result). Without it,
  the server estimates `R × balance × Risk_Percent ÷ 100`, with the balances in the Config tab.
- **KPIs follow the month on screen** (the same month as the heatmap). Open positions never count.
- **The tab is the source of truth for the category.** UPDATE with a new `Market_Category` moves the row.
- **H4** is built from 60-minute Yahoo candles (Yahoo has no 4-hour interval). **XAUUSD → GC=F** (gold futures).
- **Formula guard:** text that starts with `= + - @` gets an apostrophe, so Sheets stores it as text.
- **Heatmap is a month grid** (Mon–Sun columns, all days of the selected month), as in the approved mockup.
- **Images are resized in the browser** before upload: max width 1280 px, PNG first, then JPEG quality 0.85.
- **Errors show a toast.** Each public `Code.gs` function has try/catch and returns `{ ok: false, error }`;
  each UI handler in `App.html` runs through `guard()`. Red toast = error, green toast = saved.

## Known limits

- The Node suite tests the backend and the analytics. It does not run the user interface in a browser;
  `static.test.js` only checks the HTML. Browser tests (for example with the agent-browser skill) are a next step.
- Yahoo Finance's chart endpoint is unofficial. It can block or rate-limit Apps Script; then the app shows
  the manual upload and URL paste, as the spec asks. Apps Script may also add its own text to the User-Agent.
- A TradingView "share" link (`tradingview.com/x/...`) is a web page, not an image file. The app stores it and
  shows "Open link" when it can not show the picture.
- `setupJournal()` gives the plain-text format to the first 1,000 rows. After that, Sheets can turn date text
  into Date values; READ changes them back to `YYYY-MM-DD HH:mm`, so the app still works.
