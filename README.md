# Medication Log

[Deutsch](README.de.md) · English

Log medication and, if you like, keep track of your tablet stock in Super Productivity (20.0.0 or later).

## What it does

- Log an intake from a template, see your last entry, and edit, delete or undo entries.
- Pin and reorder favorite templates for quick entry, separately in each app profile.
- Browse your calendar, log a past intake for a selected day, and add or edit intake notes in History.
- Switch between detailed and compact History views; the compact view shows medication, dose, time and estimated effect window.
- Optionally create medication schedules with individual times and amounts, weekdays and start/end dates. Record, skip or leave planned entries open; edit or backdate plans without changing actual intake records.
- Compare weekly or monthly totals.
- See a self-estimated effect window in History, based on a template or set per entry. It does not indicate when to take another dose.
- Track tablet stock by strength. Edit or remove stock entries, restock, recount, and set low-stock alerts.
- Filter by medication and date: preview on Android, save a PDF on supported desktops.
- Switch between English (default) and Deutsch in the plugin.

## Install

1. Download `medication-log-<version>.zip` from the [latest release](../../releases/latest), not the source archive.
2. On each device, open **Settings → Plugins**, install the ZIP as-is and enable Medication Log.

Updating? Sync first, make a backup, then install v1.8.0 on every synced device before using schedules. Older versions cannot read the new schedule records.

## Screenshots

Both views use fictional demo data.

<img src="docs/images/quick-entry-demo.png" alt="Quick intake entry with the last logged intake and stock deduction" width="500">

<img src="docs/images/calendar-demo.png" alt="Calendar and daily log with sample entries" width="500">

## Privacy

The plugin uses your Super Productivity sync settings; sync encryption depends on your configuration. It has no backend or telemetry. Intake notes and estimated effect windows sync with your other plugin data but are not included in exports. PDFs are unencrypted local files. Deleted entries and notes can remain in revision history or backups. Only confirmed actual intakes count towards stock, totals and exports. The plugin logs entries; it doesn’t give dosing advice.

Original plugin developed by [germanfly5](https://github.com/germanfly5). Licensed under [Apache 2.0](LICENSE); see [NOTICE](NOTICE) and [third-party notices](THIRD_PARTY_NOTICES.md).

[Contributing](CONTRIBUTING.md) · [Security](SECURITY.md)
