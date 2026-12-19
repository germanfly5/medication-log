# Medication Log

[Deutsch](README.de.md) · English

Medication Log is a plugin for Super Productivity 19.3.0 or later. It records
medication intakes and optionally tracks tablet stock. It provides a record of
what you entered and gives no medication or dosing recommendations.

## Install and update

1. Download the installable `medication-log-1.4.0.zip` from the release assets
   or use the identical ZIP built locally. Keep the ZIP intact.
2. Install it on each device under **Settings → Plugins**. On newer hosts,
   choose **Community → Install from file**. Enable **Medication Log** and open it
   from the app menu.
3. For an update, sync first and install over the existing plugin. Its ID
   remains `einnahmeprotokoll`. Existing templates, entries and history carry
   over without migration. Sync again and choose **Reload** in the plugin.

All syncing devices, including any currently offline, need plugin 1.1.0 or
later before you use Delete or Undo, and 1.3.0 or later before you add stock.
Older clients can block writes after downloading records they cannot read.
If an old device logged intakes offline after stock was enabled, update it,
sync, and physically recount the affected stock.

## Language and logging

**English** is the default. Choose **English** or **Deutsch** at the top
of the plugin. The choice stays in the local app or browser profile, outside
sync. Plugin-list metadata stays in English. Names and units you entered stay
as entered. Amounts accept either a decimal point or comma.

Create or archive templates, log or correct entries, and review the last
resolved intake for the selected template without prefilling an amount.
History includes a day list and calendar. Comparisons show this week or month
alongside the preceding period, using equal elapsed windows for ongoing
periods where possible. Weeks start on Monday. Totals stay separate by
template and unit. Unresolved edits are shown with their version history.

## Optional tablet stock

Under **Templates → Manage tablet stock**, add a named stock for each
strength and optionally set a low-stock threshold. Existing entries are
not deducted retroactively. Before saving, review the proposed deduction.
An automatic deduction requires a single stock for the template, the same
unit and an exact whole number of pieces. You can also choose a stock and
whole piece count explicitly or log without a deduction.

Restocking adds pieces. A recount records a new physical count. Edits,
deletions and Undo update deductions against that count. If synced changes
make the balance uncertain, resolve intake conflicts, sync all devices
and recount. Negative calculated stock is flagged and still allows logging.

## Sync, privacy and PDF

The plugin stores its records through Super Productivity and uses the host's
configured sync, including encrypted Nextcloud sync if enabled there.
A locally visible entry does not confirm sync to another device. The plugin
has no backend or telemetry. Privacy also depends on host settings and device
access. Deleted versions can remain in history and backups.

In **Export**, select templates and an inclusive date range. Android shows a
local filtered preview. For a PDF, sync to desktop, reload and repeat the
selection. Choose **Create PDF → Save PDF** on a desktop host that allows plugin
downloads. On an older desktop host with a print dialog, use **Print / save as
PDF**. The generated PDF is an unencrypted local file outside the plugin sync.

## Build and test

Use Node.js 20+, Python 3.9+ for the build and Python 3.10+, Playwright 1.62.0,
Chromium and Poppler (`pdftotext`, `pdfinfo`) for the tests.

```sh
npm ci --ignore-scripts
python3 scripts/build.py --source
node --test tests/model.test.mjs
CHROMIUM_PATH=/usr/bin/chromium python3 tests/test_plugin.py
```

The outputs in `dist/` are `medication-log-1.4.0.zip` and, with `--source`,
`medication-log-1.4.0-source.zip`. Tests use fictitious data and simulated
stores. For the build dependencies, see [third-party notices](THIRD_PARTY_NOTICES.md).
