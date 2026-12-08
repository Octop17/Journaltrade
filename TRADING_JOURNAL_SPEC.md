# TECHNICAL SPECIFICATION: Personal Multi-Asset Trading Journal (Google Stack)

> **Build notes (status 2026-12-08).** The build in `src/` follows this spec, with these approved changes.
> The README section "Decisions that differ from or add to the spec" has the full list.
>
> | Spec item | Build | Why |
> |---|---|---|
> | §2 `Image_URL` = `uc?export=view&id=…`; §4 sharing "link-accessible" | Images stay **private**. No `setSharing()`. `Image_URL` keeps the Drive view link; the app shows the image through `getImageData(fileId)`. | Approved by the owner, 2026-12-08 |
> | §4 Image replacement: trash old file **before** saving the new one | New file is saved first; the old file goes to trash after the row points to the new file | If the save fails, the old image stays |
> | §5 "7-Day Calendar Heatmap" | **Month grid** with Mon–Sun columns (all days of the selected month), as in the approved mockup | Approved by the owner, 2026-12-08 |
> | §5 KPIs | KPIs follow the month on screen (same month as the heatmap) | Matches the mockup |
> | §3 H4 timeframe | Built from 60-minute Yahoo candles; `XAUUSD → GC=F` | Yahoo has no 4-hour interval |
> | Upload size | Client resize to max width 1280 px, PNG then JPEG quality 0.85 | Engineering rule 3 |
>
> Design reference: the "Trading Journal" design artifact (desktop + mobile mockups).

---

## 1. System Overview & Core Philosophy

**Objective:** Build a responsive, mobile-and-desktop web application (SPA) for logging, reviewing, and auditing personal **Stock** and **Forex** trades.

**Tech Stack (Zero-Framework / Vanilla):**
- **Frontend:** Pure HTML5, CSS3 (Responsive Grid/Flexbox, Dark Mode UI), Vanilla JavaScript (ES6+), and **TradingView Lightweight Charts™** (via CDN) for interactive OHLC rendering and HTML5 `<canvas>` snapshot capture.
- **Backend / API:** Google Apps Script (GAS) Web App (`doGet` and `doPost`) serving the frontend via `HtmlService`.
- **Database:** Google Sheets (Single Spreadsheet with separated category context).
- **File Storage:** Google Drive (Dedicated folder `Trading_Journal_Snapshots` for storing PNG/JPG setup illustrations).

**Security & Access Control:**
Deployed as Google Apps Script Web App with **Execute as: Me** and **Who has access: Only myself** (or explicitly selected Google Account). Relies natively on Google OAuth session across mobile and desktop browsers—zero custom login screens or hardcoded PINs required.

---

## 2. Database Schema (Google Sheets)

Use a single Google Spreadsheet with two strictly separated context tabs/categories (or unified schema filtered cleanly by `Market_Category` = `STOCK` vs `FOREX` so currency scales never collide):
- **Tab 1:** `Logs_Forex` (Currency: USD / Pips / R-Multiple)
- **Tab 2:** `Logs_Stock` (Currency: IDR or USD / % Gain / R-Multiple)
- **Tab 3:** `Config` (Stores `DRIVE_FOLDER_ID` and user default risk settings)

### Exact Column Structure (Both `Logs_Forex` & `Logs_Stock`)

| Col | Header | Type | Description |
|---|---|---|---|
| A | `Trade_ID` | String | Unique ID (`TRD-{EPOCH_MS}`), primary key for Edit/Delete |
| B | `Market_Category` | String | `"FOREX"` or `"STOCK"` |
| C | `Open_Date` | ISO String | Entry timestamp (`YYYY-MM-DD HH:mm`) |
| D | `Close_Date` | ISO String | Realized exit timestamp (`YYYY-MM-DD HH:mm`) — **Drives Heatmap** |
| E | `Status` | String | `"OPEN"` or `"REALIZED"` |
| F | `Ticker` | String | Asset symbol (e.g., `EURUSD`, `XAUUSD`, `BBCA.JK`, `NVDA`) |
| G | `Direction` | String | `"LONG"` or `"SHORT"` |
| H | `Timeframe` | String | Chart TF (e.g., `M15`, `H1`, `H4`, `D1`) |
| I | `Setup_Tag` | String | Strategy/Setup name (e.g., `Breakout`, `SMC OB`, `Pullback`) |
| J | `Entry_Price` | Number | Entry execution price |
| K | `Stop_Loss` | Number | Stop loss price |
| L | `Take_Profit` | Number | Target take profit price |
| M | `Exit_Price` | Number | Actual realized exit price |
| N | `Risk_Percent` | Number | Account risk % (e.g., `1.0`) |
| O | `PnL_Nominal` | Number | Net realized monetary PnL (in category's base currency) |
| P | `PnL_R` | Number | Realized R-Multiple (e.g., `+2.5` or `-1.0`) |
| Q | `Image_Drive_ID` | String | Google Drive File ID (empty if external URL is used) |
| R | `Image_URL` | String | Direct thumbnail/view URL (`https://drive.google.com/uc?export=view&id=...`) |
| S | `Notes` | String | Pre-trade thesis & post-trade review notes |
| T | `Updated_At` | ISO String | Last modified timestamp |

---

## 3. Market Data & Auto-Snapshot Pipeline

**Server-Side OHLC Proxy (`fetchMarketOHLC(ticker, timeframe)` in GAS):**
- Uses `UrlFetchApp.fetch()` to query free Yahoo Finance Chart JSON endpoint:
  `https://query1.finance.yahoo.com/v8/finance/chart/{SYMBOL}?interval={TF}&range={RANGE}`
- Symbol auto-mapper:
  - Forex: appends `=X` if missing (e.g., `EURUSD` -> `EURUSD=X`, `XAUUSD` -> `GC=F` or `XAUUSD=X`).
  - Indonesian Stocks: supports `.JK` suffix (e.g., `BBCA.JK`).
  - US Stocks: raw ticker (e.g., `AAPL`).
- Returns clean JSON array `[{ time, open, high, low, close }]` to the frontend.

**Frontend Chart & Canvas Snapshot:**
- Renders OHLC candles in **TradingView Lightweight Charts™**.
- Automatically draws horizontal price lines (`createPriceLine`) on the chart for **Entry (Blue)**, **Stop Loss (Red)**, and **Take Profit (Green)** based on user form inputs.
- Clicking **"Capture Chart Snapshot"** extracts Base64 PNG via `chart.takeScreenshot().toDataURL('image/png')`.

**Graceful Fallback:**
If the free market endpoint fails, returns empty data, or is rate-limited for an obscure ticker, the UI automatically displays a non-blocking banner and activates **Manual File Upload** (from phone gallery / desktop screenshot) or **External Image URL Paste** (e.g., TradingView snapshot link).

---

## 4. CRUD & Misinput Correction Lifecycle

**Create (`action: "CREATE"`):**
If Base64 image data is provided, GAS decodes it (`Utilities.base64Decode`), creates a Blob, saves it into `Trading_Journal_Snapshots` Drive folder, sets sharing to viewer/link-accessible for seamless `<img>` rendering, and writes the new row with `Image_Drive_ID` and `Image_URL`.

**Read (`action: "READ"`):**
Fetches all rows from both `Logs_Forex` and `Logs_Stock` in a single payload so switching tabs on the frontend is instantaneous without extra network roundtrips.

**Update / Correct Misinput (`action: "UPDATE"`):**
- Locates row by `Trade_ID`.
- Updates any edited text/numeric fields.
- **Image Replacement Rule:** If a new image is uploaded/captured during an edit AND an old `Image_Drive_ID` exists, GAS permanently deletes/trashes the old Drive file (`DriveApp.getFileById(oldId).setTrashed(true)`) before saving the new file and updating `Image_Drive_ID` + `Image_URL`.

**Delete (`action: "DELETE"`):**
- Locates row by `Trade_ID`.
- Permanently trashes the associated file in Google Drive (if `Image_Drive_ID` is present) and deletes the row from Google Sheets.

---

## 5. Analytics & 7-Day Realized Heatmap Rules

**Strict Context Separation:**
Top-level toggle switch: **`[ FOREX ]` | `[ STOCK ]`**.
Switching categories recalculates all KPIs, Heatmap cells, and Trade Cards strictly from that category's dataset.

**Realized-Only Calculation:**
Only trades with `Status === "REALIZED"` and a valid `Close_Date` are included in PnL totals, Winrate, Profit Factor, and Heatmap cells. (`OPEN` trades appear in a separate "Active Positions" badge/filter).

**7-Day Calendar Heatmap (Mon–Sun):**
- Full 7-day grid (Monday to Sunday) covering all calendar days of the selected month.
- **Color Hue:** Green (`#10b981`) if daily net `PnL_Nominal > 0`; Red (`#ef4444`) if `< 0`; Neutral Slate if `0` or no trades.
- **Color Opacity / Intensity (Activity Volume):** Driven by **total count of realized trades closed on that date** (`1 trade` = 30% opacity, `2-3 trades` = 60% opacity, `4+ trades` = 95% opacity).
- **Cell Content:** Date number, trade count badge (e.g., `3t`), and compact net PnL / R-multiple. Clicking any day filters the journal list below to that exact date.

---

## 6. File Deliverables Structure (Google Apps Script Project)

- `Code.gs` — Backend API (`doGet`, `doPost`, Sheets CRUD, Drive upload/cleanup, Yahoo Finance OHLC proxy).
- `Index.html` — Main responsive HTML shell (Mobile bottom-nav / Desktop sidebar layout + Trade Entry/Edit Modal + Fullscreen Image Lightbox).
- `Styles.html` — Modular CSS included via `<?!= include('Styles'); ?>` (Dark theme, CSS Grid 7-day heatmap, mobile touch targets).
- `App.html` — Modular Vanilla JS included via `<?!= include('App'); ?>` (State management, Category switcher, Lightweight Charts integration, Base64 image compressor, CRUD client).
- `DEPLOYMENT.md` — Step-by-step setup guide (creating the Google Sheet, pasting files into `script.google.com`, and deploying as Web App).
