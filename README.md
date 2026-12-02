# DG Fuel Share

A small web page on top of the group's Google Sheet. It records meter readings, fuel refills
and the DHBVN common bill, then posts each house's share as a message you can send on WhatsApp,
along with a Splitwise-style settle-up (who pays whom, and how much).

The sheet stays the backend. The script only adds rows; existing rows are never changed.

## How shares are calculated

Same as the sheet. A cycle runs from one refill to the next and uses the first refill's fuel.

- Fuel share = ROUNDUP(house units / all units in the cycle x refill cost)
- Common share = fuel share of the common meters / number of DG-active houses
- Bill = fuel share + common share + advance for the next refill - advance already paid
- DHBVN: each plot's common grid meter units x unit rate, total split over DHBVN-active houses

Everyone who pays (a refill, a DHBVN bill, or a settle-up transfer) is credited in the
**Ledger** tab, and every house is charged its share. The page lists the fewest transfers
that clear all balances.

## Files

| File | What it does |
| --- | --- |
| `src/Calc.js` | All calculations, no sheet access |
| `src/Code.js` | Reads and writes the sheet, serves the page |
| `src/Index.html` | The web page |
| `src/appsscript.json` | Apps Script settings (time zone, web app access) |
| `test/` | Tests that reproduce the sheet's past cycles (`npm test`) |

## Setup (once per sheet)

1. Open the sheet, then **Extensions > Apps Script**.
2. Create script files `Calc`, `Code` and an HTML file `Index`, and paste in the matching files
   from `src/`. In **Project Settings**, tick "Show appsscript.json" and paste `src/appsscript.json`.
3. Pick `setup` in the function list and click **Run** (approve access the first time). This adds
   the **Setup**, **Settings** and **Ledger** tabs.
4. In **Setup**, fill in each house's member name and check the active flags. When floor 4 joins,
   change its DG Active to `yes`.
5. **Deploy > New deployment > Web app**. Execute as: Me. Who has access: Anyone with a Google
   account. Share the web app link in the WhatsApp group.

Another group can use it by making a copy of their sheet in the same format and repeating these steps.

## Tests

```
npm test
```
