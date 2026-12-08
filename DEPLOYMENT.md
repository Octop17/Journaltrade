# Deployment — Personal Multi-Asset Trading Journal

This procedure installs the journal in your Google account. Do the steps in sequence.
Time: approximately 15 minutes. You need one Google account. You do not need a server.

## 1. What you get

| Part | Where | Made by |
|---|---|---|
| Trade data | Google Sheet, tabs `Logs_Forex`, `Logs_Stock` (20 columns each) | `setupJournal()` |
| Settings | Same Sheet, tab `Config` | `setupJournal()` |
| Setup images | Google Drive folder `Trading_Journal_Snapshots` (private) | `setupJournal()` |
| Backend + web page | Apps Script project bound to the Sheet (`Code.gs`, `Index.html`, `Styles.html`, `App.html`) | You (copy from `src/`) |
| Chart library | TradingView Lightweight Charts v5, official CDN (unpkg) | Loaded by `Index.html` |

## 2. Make the Google Sheet

1. Open <https://sheets.new>. A new empty Sheet opens.
2. Give it a name, for example `Trading Journal`.
3. Do not add tabs or headers. The setup function makes them.

## 3. Make the Apps Script project

1. In the Sheet, click **Extensions → Apps Script**. The editor opens in a new tab.
2. Rename the project, for example `Trading Journal`.
3. Click **Project Settings** (gear icon). Turn on **Show "appsscript.json" manifest file in editor**.
   Set the **Time zone** to your local zone if it is not `Asia/Makassar`.
4. Go back to **Editor**. Make these files and paste the full content from the repo:

   | File in editor | Type | Source in repo |
   |---|---|---|
   | `Code.gs` | Script (replace the default content) | `src/Code.gs` |
   | `Index` | HTML | `src/Index.html` |
   | `Styles` | HTML | `src/Styles.html` |
   | `App` | HTML | `src/App.html` |
   | `appsscript.json` | Manifest | `src/appsscript.json` |

   CAUTION: The HTML file names must be exactly `Index`, `Styles` and `App` (the editor adds `.html`).
   `doGet()` and `include()` look for these names.
5. Click **Save** (disk icon).

## 4. Run the setup one time

1. In the function list at the top of the editor, select `setupJournal`.
2. Click **Run**.
3. Google asks for permissions. Click **Review permissions**, select your account, then **Allow**.
   If you see "Google hasn't verified this app", click **Advanced → Go to Trading Journal (unsafe)**.
   This is normal for your own script.
4. Open **Execution log**. You must see `Trade Journal is ready: {...}` with the Sheet ID and the folder ID.

The script asks for these permissions:

| Scope | Why |
|---|---|
| `spreadsheets` | Read and write the trade rows |
| `drive` | Save setup images, and move old images to the trash |
| `script.external_request` | Get candles from Yahoo Finance for the chart snapshot |

You can run `setupJournal` again at any time. It repairs missing tabs and headers. It does not delete data.

## 5. Set your values in the Config tab

Open the Sheet, tab `Config`. Change the values in column B:

| Key | Default | Set to |
|---|---|---|
| `ACCOUNT_BALANCE_FOREX` | 10000 | Your Forex account balance |
| `ACCOUNT_BALANCE_STOCK` | 50000000 | Your stock (JCI / IDX) account balance |
| `DEFAULT_RISK_PERCENT` | 1 | Your usual risk per trade, in % |
| `CURRENCY_FOREX` | USD | Base currency of the Forex account |
| `CURRENCY_STOCK` | IDR | Base currency of the stock account |
| `DRIVE_FOLDER_ID` | (filled in) | Do not change, unless you want a different folder (paste its ID) |

1R = balance × Risk_Percent ÷ 100. The app uses 1R to estimate `PnL_Nominal` when you do not type it.

You do not need **Script Properties** for a bound script. (Only a standalone script stores `SPREADSHEET_ID` there; `setupJournal()` does it.)

## 6. Deploy the web app

1. In the editor, click **Deploy → New deployment**.
2. Click the gear icon next to **Select type**, then select **Web app**.
3. Set:
   - **Description:** `v1`
   - **Execute as:** **Me**
   - **Who has access:** **Only myself**
4. Click **Deploy**. Copy the **Web app URL** (it ends with `/exec`).
5. Open the URL in your browser. The dashboard shows.

WARNING: Do not set "Who has access" to "Anyone". The app has no login screen of its own. Google sign-in is the only protection.

## 7. Use it on your phone

1. Open the `/exec` URL on the phone, in Chrome or Safari, with the same Google account.
2. Add it to the home screen: Chrome **⋮ → Add to Home screen**, Safari **Share → Add to Home Screen**.

## 8. Update the app after a code change

1. Paste the new file content into the editor and click **Save**.
2. Click **Deploy → Manage deployments**, select the deployment, click the pencil icon.
3. In **Version**, select **New version**, then **Deploy**. The `/exec` URL stays the same.

To test before you deploy, use **Deploy → Test deployments** (the `/dev` URL runs the last saved code).

## 9. Optional: clasp (push from your computer)

1. Install Node.js 22 or newer, then: `npm install -g @google/clasp`
2. `clasp login`
3. Turn on the Apps Script API: <https://script.google.com/home/usersettings>
4. Copy `.clasp.json.example` to `.clasp.json`. Put your **Script ID** in it
   (editor → Project Settings → IDs → Script ID).
5. `clasp push` sends all files in `src/` to the project. Then do step 8 to make a new version.

Do not commit `.clasp.json` or `~/.clasprc.json`. The second file has your login token.

## 10. Test without Google (developer)

`npm test` runs the Node test suite. It simulates Sheets, Drive and Yahoo Finance. You do not need `npm install`.

## 11. Troubleshooting

| Symptom | Cause | Remedy |
|---|---|---|
| "google.script.run is not available" | You opened `Index.html` as a local file | Open the `/exec` URL |
| Page says "could not open … Index, Styles and App" | A file name is wrong | Rename the HTML files to `Index`, `Styles`, `App` |
| "Could not load trades" | `setupJournal` did not run, or a header was changed | Run `setupJournal` again |
| Chart shows "rate limited" or "no chart data" | Yahoo Finance blocked the request | Use **Upload file** or **Paste image URL** |
| Old code runs after a change | The deployment uses an old version | Do step 8 (New version) |
| "Another save is still running" | Two saves at the same time | Wait a few seconds, then save again |
