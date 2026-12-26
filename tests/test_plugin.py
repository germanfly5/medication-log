"""Run the built plugin through its UI with isolated, simulated host stores."""

import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import unittest
from zipfile import ZipFile

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]
ZIP = "medication-log-1.8.0.zip"
URL = "http://127.0.0.1:18731/index.html"
HOST_URL = "http://127.0.0.1:18731/host.html"
DATE = "2025-01-02"
HOST = """
(() => {
  const storageName = 'isolated-simulated-plugin-host';
  const applied = new Map(JSON.parse(localStorage.getItem(storageName) ?? '[]'));
  const queued = new Map();
  const writes = [];
  window.testHost = {
    applied, queued, writes, defer: false, rejectWrite: false, rejectList: false,
    extraKeys: [],
    apply(records) {
      for (const [key, data] of records) {
        const existing = applied.get(key);
        if (existing !== undefined && existing !== data) throw new Error('Key overwrite');
        applied.set(key, data);
      }
      localStorage.setItem(storageName, JSON.stringify([...applied]));
    },
    flush() { this.apply(queued); queued.clear(); }
  };
  window.PluginAPI = {
    async persistDataSynced(data, key) {
      if (!/^log:v1:(template|intake|stock|plan):[0-9a-f]{32}(?:-[0-9]{8}-[0-9]{4})?:[0-9a-f]{32}$/.test(key)) {
        throw new Error('Key outside test namespace');
      }
      writes.push([key, data]);
      if (testHost.defer) queued.set(key, data);
      else testHost.apply([[key, data]]);
      if (testHost.rejectWrite) throw new Error('Missing acknowledgement');
    },
    async listSyncedDataKeys(prefix) {
      if (testHost.rejectList) throw new Error('Unsupported method');
      return [...applied.keys()].filter(key => key.startsWith(prefix)).concat(testHost.extraKeys);
    },
    async loadSyncedData(key) { return queued.get(key) ?? applied.get(key) ?? null; }
  };
})();
"""


def build(directory):
    subprocess.run([sys.executable, str(ROOT / "scripts/build.py"), "--out-dir", directory],
                   check=True, stdout=subprocess.DEVNULL)
    return Path(directory) / ZIP


class PluginTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        with tempfile.TemporaryDirectory() as output:
            with ZipFile(build(output)) as archive:
                cls.html = archive.read("index.html")
        cls.playwright = sync_playwright().start()
        cls.addClassCleanup(cls.playwright.stop)
        cls.browser = cls.playwright.chromium.launch(executable_path=os.environ.get("CHROMIUM_PATH"))
        cls.addClassCleanup(cls.browser.close)

    def open_plugin(self, setup="", timezone="Europe/Berlin", storage_state=None, sandbox=None, german=True):
        context = self.browser.new_context(viewport={"width": 360, "height": 740},
                                           timezone_id=timezone, locale="de-DE", storage_state=storage_state)
        self.addCleanup(context.close)
        seed_language = "localStorage.setItem('einnahmeprotokoll:language', 'de');" if german else ""
        context.add_init_script(seed_language + HOST + setup)
        requests = []

        def route(request_route):
            if request_route.request.url == URL:
                request_route.fulfill(body=self.html, content_type="text/html; charset=utf-8")
            elif sandbox is not None and request_route.request.url == HOST_URL:
                request_route.fulfill(
                    body=f'<iframe name="plugin" sandbox="{sandbox}" src="{URL}"></iframe>',
                    content_type="text/html",
                )
            else:
                requests.append(request_route.request.url)
                request_route.abort()

        context.route("**/*", route)
        self.addCleanup(lambda: self.assertEqual(requests, [], "Unexpected outbound request"))
        page = context.new_page()
        page.clock.set_fixed_time("2025-10-09T08:53:20Z")  # Fixed for deterministic form defaults.
        page_errors = []
        page.on("pageerror", lambda error: page_errors.append(error))
        self.addCleanup(lambda: self.assertEqual(page_errors, [], "Uncaught page error"))
        page.goto(URL if sandbox is None else HOST_URL)
        plugin = page if sandbox is None else page.frame_locator('iframe[name="plugin"]')
        expect(plugin.locator("#reload")).to_be_enabled()
        return page

    def view(self, page, name):
        page.get_by_role("navigation", name="Einnahmeprotokoll").get_by_role("button", name=name, exact=True).click()

    def setup_template(self, page, name="Fiktiv A", unit="Testeinheiten"):
        self.view(page, "Vorlagen")
        panel = page.locator("#templates-panel")
        if panel.get_attribute("open") is None:
            panel.locator(":scope > summary").click()
        form = page.locator("#add-template")
        expect(form.locator('[name="name"]')).to_be_enabled()
        form.get_by_label("Name", exact=True).fill(name)
        form.get_by_label("Einheit", exact=True).fill(unit)
        form.get_by_role("button", name="Vorlage anlegen").click()
        expect(page.locator("#templates")).to_contain_text(name)
        return page.locator("#templates li").filter(has_text=name).first

    def intake(self, page, amount="0,25", date=DATE, time="12:04"):
        self.view(page, "Erfassen")
        if page.locator("#capture-time").get_attribute("open") is None:
            page.locator("#capture-time > summary").click()
        form = page.locator("#add-intake")
        form.locator('[name="date"]').fill(date)
        form.locator('[name="time"]').fill(time)
        form.locator('[name="amount"]').fill(amount)
        form.get_by_role("button", name="Eintrag speichern").click()
        expect(page.locator("#reload")).to_be_enabled()
        return form

    def correct(self, page, amount, date=None, time=None, current_amount=None):
        self.view(page, "Verlauf")
        scope = page.locator("#day-entries")
        if current_amount is not None:
            scope = scope.locator(":scope > li").filter(has_text=current_amount)
        scope.get_by_role("button", name="Korrigieren").first.click()
        modal = page.get_by_role("dialog")
        modal.locator('[name="amount"]').fill(amount)
        if date:
            modal.locator('[name="date"]').fill(date)
        if time:
            modal.locator('[name="time"]').fill(time)
        modal.get_by_role("button", name="Änderung speichern").click()
        expect(modal).not_to_be_visible()

    def load(self, page, records=None):
        if records is not None:
            page.evaluate("records => testHost.apply(records)", records)
        page.locator("#reload").click()
        expect(page.locator("#reload")).to_be_enabled()

    def day(self, page, date=DATE):
        self.view(page, "Verlauf")
        page.get_by_label("Datum anzeigen").fill(date)

    def records(self, page):
        return page.evaluate("[...testHost.applied]")

    def test_reproducible_zip(self):
        with tempfile.TemporaryDirectory() as a, tempfile.TemporaryDirectory() as b:
            left, right = build(a), build(b)
            self.assertEqual(left.read_bytes(), right.read_bytes())
            with ZipFile(left) as archive:
                self.assertIsNone(archive.testzip())
                notices = ("LICENSE", "NOTICE", "THIRD_PARTY_NOTICES.md")
                self.assertEqual(archive.namelist(), [*notices, "icon.svg", "index.html", "manifest.json"])
                for name in notices:
                    self.assertEqual(archive.read(name), (ROOT / name).read_bytes())
                manifest = json.loads(archive.read("manifest.json"))
                self.assertEqual(manifest["id"], "einnahmeprotokoll")
                self.assertEqual(manifest["icon"], "icon.svg")
                self.assertEqual(archive.read(manifest["icon"]), (ROOT / "plugin/icon.svg").read_bytes())
                self.assertEqual(manifest["version"], "1.8.0")
                self.assertEqual(manifest["minSupVersion"], "20.0.0")
                self.assertEqual(manifest["permissions"], [])
                self.assertEqual(manifest["dataSharing"], [])
                self.assertEqual(manifest["name"], "Medication Log")
                html = archive.read("index.html").decode()
                for fixture_or_external_asset in ("Fiktiv A", "Einnahmeprotokoll – TEST", "m2:v1:",
                                                  "test-entry:v1:", "<script src=", "@import"):
                    self.assertNotIn(fixture_or_external_asset, html)

    def test_translation_catalog_covers_all_keys_used_by_plugin(self):
        plugin = ROOT / "plugin"
        source = (plugin / "i18n.mjs").read_text()
        en, de = source.split("  de: {", 1)
        de = de.split("\n};", 1)[0]
        key_lines = re.compile(r'^    (\w+): (".*"),?$', re.MULTILINE)
        keys = []
        for catalog in (en, de):
            entries = key_lines.findall(catalog)
            self.assertEqual(len(entries), len(dict(entries)))
            self.assertTrue(all(json.loads(text).strip() for _, text in entries))
            keys.append(set(dict(entries)))
        self.assertEqual(*keys)
        used = set(re.findall(r'data-i18n(?:-label)?="(\w+)"', (plugin / "index.html").read_text()))
        for path in [*plugin.glob("*.js"), *plugin.glob("*.mjs")]:
            used.update(re.findall(r"\bt\('([A-Za-z0-9]+)'\)", path.read_text()))
        self.assertEqual(keys[0], used)

    def test_english_default_local_language_restart_and_bilingual_pdf(self):
        page = self.open_plugin(german=False)
        expect(page.locator("html")).to_have_attribute("lang", "en-GB")
        self.assertEqual(page.evaluate("navigator.language"), "de-DE")
        language = page.get_by_role("combobox", name="Language")
        expect(language).to_have_value("en")
        expect(page.locator("#quick-heading")).to_have_text("Log an intake")
        language.select_option("de")
        expect(page.locator("#reload")).to_be_enabled()
        expect(page.locator("#quick-heading")).to_have_text("Einnahme erfassen")
        self.setup_template(page, name="Fiktiv Äther", unit="mg")
        self.create_stock(page, qty="300", threshold="299")
        self.capture_now(page, "2")
        self.save_capture(page)
        self.capture_now(page, "1,5")
        page.locator("#quick-stock select").select_option("")
        self.save_capture(page)
        expect(page.locator("#stock-notice")).to_contain_text("Niedriger Bestand: 298 Stück")
        before = self.records(page)
        page.get_by_role("combobox", name="Sprache").select_option("en")
        expect(page.locator("#reload")).to_be_enabled()
        expect(page.locator("#stock-notice")).to_contain_text("Low stock: 298 pieces")
        self.assertTrue(page.evaluate("document.documentElement.scrollWidth <= innerWidth"))
        expect(page.locator("#last-intake")).to_contain_text("Last logged")
        self.assertEqual(self.records(page), before)

        for lang, tab_names, labels, values in (
            ("en", ("History", "Compare", "Templates", "Export"),
             ("From", "Through (inclusive)", "Create PDF", "Save PDF"),
             ("Medication log", "Date and time", "09/10/2025", "1.5 mg", "medication-log.pdf")),
            ("de", ("Verlauf", "Vergleiche", "Vorlagen", "Export"),
             ("Von", "Bis einschließlich", "PDF erstellen", "PDF speichern"),
             ("Einnahmeprotokoll", "Datum und Uhrzeit", "09.10.2025", "1,5 mg", "einnahmeprotokoll.pdf")),
        ):
            page.locator("#plugin-language").select_option(lang)
            expect(page.locator("#reload")).to_be_enabled()
            navigation = page.locator("nav")
            for tab, heading in zip(tab_names[:3], (
                ("Daily log", "Period overview", "Manage templates") if lang == "en"
                else ("Tagesprotokoll", "Zeitraumübersicht", "Vorlagen verwalten")
            )):
                navigation.get_by_role("button", name=tab, exact=True).click()
                expect(page.get_by_text(heading, exact=True)).to_be_visible()
            navigation.get_by_role("button", name=tab_names[3], exact=True).click()
            page.get_by_label(labels[0], exact=True).fill("2025-10-09")
            page.get_by_label(labels[1], exact=True).fill("2025-10-09")
            page.get_by_role("checkbox", name="Fiktiv Äther · mg").check()
            page.get_by_role("button", name=labels[2], exact=True).click()
            with page.expect_download() as download:
                page.get_by_role("link", name=labels[3], exact=True).click()
            self.assertEqual(download.value.suggested_filename, values[-1])
            report = subprocess.check_output(["pdftotext", "-layout", download.value.path(), "-"], text=True)
            for text in (*values[:-1], "Fiktiv Äther"):
                self.assertIn(text, report)
        self.assertEqual(self.records(page), before)
        reopened = self.open_plugin(german=False, storage_state=page.context.storage_state())
        expect(reopened.locator("html")).to_have_attribute("lang", "de-DE")
        expect(reopened.get_by_role("combobox", name="Sprache")).to_have_value("de")
        self.assertEqual(self.records(reopened), before)

    def test_favorites_reorder_persist_and_only_select(self):
        page = self.open_plugin()
        for name in ("Fiktiv A", "Fiktiv B", "Fiktiv C"):
            self.setup_template(page, name, unit="tab")
        self.view(page, "Erfassen")
        page.locator("#quick-template").select_option(label="Fiktiv B · tab")
        self.intake(page, "7")
        original = self.records(page)
        self.view(page, "Vorlagen")
        for name in ("Fiktiv B", "Fiktiv C"):
            page.locator("#templates > li").filter(has_text=name).get_by_role(
                "button", name="An Favoriten anheften").click()
        page.locator("#templates > li").filter(has_text="Fiktiv C").get_by_role(
            "button", name="Nach oben").click()
        self.view(page, "Erfassen")
        picks = page.locator("#favorite-choices > button")
        expect(picks).to_have_text(["Fiktiv C · tab", "Fiktiv B · tab"])
        expect(page.locator("#quick-template option")).to_have_text(
            ["Vorlage wählen", "Fiktiv C · tab", "Fiktiv B · tab", "Fiktiv A · tab"])
        page.locator("#favorite-choices").get_by_role("button", name="Fiktiv C · tab").click()
        page.locator("#favorite-choices").get_by_role("button", name="Fiktiv B · tab").click()
        expect(page.locator("#quick-template option:checked")).to_have_text("Fiktiv B · tab")
        expect(page.locator("#add-intake [name=amount]")).to_have_value("")
        self.assertEqual(self.records(page), original)
        self.assertTrue(page.evaluate("document.documentElement.scrollWidth <= innerWidth"))
        page.reload()
        expect(picks).to_have_text(["Fiktiv C · tab", "Fiktiv B · tab"])
        self.view(page, "Vorlagen")
        page.locator("#templates > li").filter(has_text="Fiktiv C").get_by_role(
            "button", name="Von Favoriten lösen").click()
        self.view(page, "Erfassen")
        expect(page.locator("#quick-template option")).to_have_text(
            ["Vorlage wählen", "Fiktiv B · tab", "Fiktiv A · tab", "Fiktiv C · tab"])
        self.assertEqual(self.records(page), original)

    def test_backdate_from_calendar_needs_time_and_cancel_preserves_quick_draft(self):
        page = self.open_plugin()
        self.setup_template(page, unit="mg")
        page.clock.set_fixed_time("2025-10-04T12:00:00Z")
        self.create_stock(page, qty="30")
        page.clock.set_fixed_time("2025-10-09T08:53:20Z")
        self.view(page, "Erfassen")
        quick = page.locator("#add-intake")
        quick.locator('[name="amount"]').fill("8")
        page.locator("#capture-time > summary").click()
        quick.locator('[name="time"]').fill("08:00")
        original = self.records(page)

        self.view(page, "Verlauf")
        expect(page.locator("#backdate-open")).to_be_hidden()
        page.locator("#calendar-panel > summary").click()
        page.locator('#calendar [data-day="2025-10-06"]').click()
        page.get_by_role("button", name="Kompakt", exact=True).click()
        page.get_by_role("button", name="Einnahme für diesen Tag nachtragen").click()
        form = page.locator("#backdate-form")
        expect(form.locator('[name="date"]')).to_have_value("2025-10-06")
        expect(form.locator('[name="time"]')).to_have_value("")
        form.locator('[name="amount"]').fill("2")
        form.get_by_role("button", name="Eintrag speichern").click()
        expect(page.locator("#backdate-dialog")).to_be_visible()
        self.assertTrue(form.locator('[name="time"]').evaluate("input => input.validity.valueMissing"))
        self.assertEqual(self.records(page), original)
        form.locator('[name="time"]').fill("00:15")
        form.get_by_role("button", name="Abbrechen").click()
        self.assertEqual(self.records(page), original)
        self.view(page, "Erfassen")
        expect(quick.locator('[name="amount"]')).to_have_value("8")
        expect(quick.locator('[name="time"]')).to_have_value("08:00")
        expect(quick.locator('[name="date"]')).to_have_value("2025-10-09")

        self.view(page, "Verlauf")
        page.get_by_role("button", name="Einnahme für diesen Tag nachtragen").click()
        expect(form.locator('[name="time"]')).to_have_value("")
        expect(form.locator('[name="amount"]')).to_have_value("")
        form.locator('[name="time"]').fill("00:15")
        form.locator('[name="amount"]').fill("2")
        expect(form.locator("#backdate-stock p")).to_contain_text("28 Stück")
        form.get_by_role("button", name="Eintrag speichern").click()
        expect(page.locator("#backdate-dialog")).to_be_hidden()
        expect(page.locator("#day-detail-heading")).to_contain_text("06.10.2025")
        expect(page.locator("#compact-entries time")).to_have_attribute("datetime", "2025-10-05T22:15:00.000Z")
        record = next(json.loads(data) for key, data in self.records(page) if ":intake:" in key)
        self.assertEqual(record["value"]["stock"]["qty"], "2")
        self.assertEqual(len(self.records(page)), len(original) + 1)
        self.view(page, "Erfassen")
        expect(quick.locator('[name="amount"]')).to_have_value("8")
        expect(quick.locator('[name="time"]')).to_have_value("08:00")

    def test_history_compact_keeps_date_and_shows_only_recorded_fields(self):
        page = self.open_plugin()
        name = "Fiktiv " + "Langname" * 8
        self.setup_template(page, name, "tab")
        self.intake(page, "1")
        self.intake(page, "2", time="23:50")
        self.day(page)
        cards = page.locator("#day-entries > li")
        cards.first.get_by_role("button", name="Notiz hinzufügen").click()
        note = page.locator("#note-form")
        note.locator("textarea").fill("Nur fiktive Notiz")
        note.get_by_role("button", name="Änderung speichern").click()
        cards.last.get_by_role("button", name="Wirkfenster bearbeiten").click()
        form = page.locator("#effect-form")
        form.locator('[name=delay]').fill("5")
        form.locator('[name=duration]').fill("20")
        form.get_by_role("button", name="Änderung speichern").click()
        expect(page.locator("#effect-dialog")).to_be_hidden()
        expect(page.locator("#history-detailed")).to_have_attribute("aria-pressed", "true")
        expect(cards.first).to_contain_text("Nur fiktive Notiz")
        expect(cards.last).to_contain_text("02.01.2025 · 23:55 – 03.01.2025 · 00:15")
        detailed_markup = page.locator("#day-entries").inner_html()
        records = self.records(page)

        page.locator("#calendar-panel > summary").click()
        page.get_by_role("button", name="Kompakt", exact=True).click()
        expect(page.locator("#history-compact")).to_have_attribute("aria-pressed", "true")
        expect(page.locator("#day")).to_have_value(DATE)
        expect(page.locator("#calendar-panel > summary")).to_be_visible()
        self.assertEqual(page.locator("#calendar-panel").get_attribute("open"), "")
        expect(page.locator("#day-entries")).to_be_hidden()
        listing = page.locator("#compact-entries")
        rows = listing.locator(":scope > li")
        expect(rows).to_have_count(2)
        expect(rows.first.locator("time")).to_have_text("12:04")
        expect(rows.first.locator("strong")).to_have_text(name)
        expect(rows.first).to_contain_text("1 tab")
        expect(rows.first.locator(".compact-window")).to_have_text("–")
        expect(rows.last.locator(".compact-window")).to_have_text("02.01.2025 · 23:55 – 03.01.2025 · 00:15")
        expect(listing.locator("button, details, .note-text")).to_have_count(0)
        expect(listing).not_to_contain_text("Nur fiktive Notiz")
        expect(listing).not_to_contain_text("Europe/Berlin")
        expect(page.locator("#compact-legend")).to_contain_text("Aus deinen Eingaben berechnet")
        self.assertTrue(page.evaluate("document.documentElement.scrollWidth <= innerWidth"))
        page.get_by_role("button", name="Nächster Tag").click()
        expect(page.locator("#day")).to_have_value("2025-01-03")
        expect(rows).to_have_count(0)
        page.get_by_role("button", name="Vorheriger Tag").click()
        expect(rows).to_have_count(2)
        page.get_by_role("button", name="Detailliert", exact=True).click()
        expect(page.locator("#day")).to_have_value(DATE)
        self.assertEqual(page.locator("#day-entries").inner_html(), detailed_markup)
        self.assertEqual(self.records(page), records)

        page.get_by_role("button", name="Kompakt", exact=True).click()
        reopened = self.open_plugin(german=False, storage_state=page.context.storage_state())
        reopened.locator("#plugin-language").select_option("en")
        expect(reopened.locator("#reload")).to_be_enabled()
        reopened.get_by_role("button", name="History", exact=True).click()
        reopened.get_by_label("Show date").fill(DATE)
        expect(reopened.get_by_role("button", name="Compact", exact=True)).to_have_attribute("aria-pressed", "true")
        expect(reopened.locator("#compact-legend")).to_contain_text("Estimated effect window · Based on your inputs")
        expect(reopened.locator("#compact-entries > li")).to_have_count(2)

    def setup_schedule(self, page, times="08:00, 18:00", amount="2", end="", start=None, name=None):
        self.view(page, "Vorlagen")
        card = page.locator("#templates > li")
        if name:
            card = card.filter(has_text=name)
        card.get_by_role("button", name="Einnahmeplan verwenden").click()
        form = page.locator("#plan-form")
        clocks = times.split(", ")
        amounts = amount if isinstance(amount, tuple) else (amount,) * len(clocks)
        for index, (clock, quantity) in enumerate(zip(clocks, amounts)):
            if index:
                form.get_by_role("button", name="Uhrzeit hinzufügen").click()
            form.locator('[name="slot-time"]').nth(index).fill(clock)
            form.locator('[name="slot-amount"]').nth(index).fill(quantity)
        if start:
            form.locator('[name="start"]').fill(start)
        for checkbox in form.locator('[name="weekday"]').all():
            checkbox.check()
        form.locator('[name="end"]').fill(end)
        form.get_by_role("button", name="Änderung speichern").click()
        expect(page.locator("#plan-dialog")).to_be_hidden()

    def test_schedule_explicit_log_skip_and_forward_edits(self):
        page = self.open_plugin()
        self.setup_template(page, unit="mg")
        self.create_stock(page, qty="30")
        self.intake(page, "1")
        nav = page.locator("nav")
        expect(nav.get_by_role("button", name="Einnahmeplan")).to_be_hidden()
        self.setup_schedule(page, amount=("2", "1"), end="2025-10-11")
        self.view(page, "Einnahmeplan")
        rows = page.locator("#schedule-today > li")
        expect(rows).to_have_count(2)
        expect(rows.first).to_contain_text("08:00")
        expect(rows.first).to_contain_text("Geplante Menge: 2 mg")
        expect(rows.last).to_contain_text("Geplante Menge: 1 mg")
        expect(rows.first).to_contain_text("Nicht erfasst")
        before = self.records(page)
        rows.first.get_by_role("button", name="Als ausgelassen markieren").click()
        expect(page.locator("#skip-dialog")).to_be_visible()
        page.locator("#skip-dialog").get_by_role("button", name="Abbrechen").click()
        self.assertEqual(self.records(page), before)
        rows.first.get_by_role("button", name="Als ausgelassen markieren").click()
        page.locator("#skip-confirm").click()
        expect(rows.first).to_contain_text("Ausgelassen")
        rows.first.get_by_role("button", name="Offenlassen").click()
        expect(rows.first).to_contain_text("Nicht erfasst")
        self.view(page, "Vorlagen")
        expect(page.locator("#stock-list")).to_contain_text("Bestand abgleichen")
        # Recount absorbs the unrelated backdated intake; skip/open must add no deduction.
        self.stock_event(page, "count", "30")
        expect(page.locator("#stock-list")).to_contain_text("30 Stück")
        self.view(page, "Einnahmeplan")
        before = self.records(page)
        rows.first.get_by_role("button", name="Einnahme erfassen", exact=True).click()
        dialog = page.locator("#backdate-form")
        expect(dialog.locator('[name="amount"]')).to_have_value("2")
        expect(dialog.locator('[name="date"]')).to_have_value("2025-10-09")
        expect(dialog.locator('[name="time"]')).to_have_value("08:00")
        self.assertEqual(self.records(page), before)
        dialog.locator('[name="time"]').fill("10:53")
        dialog.locator('[name="amount"]').fill("3")
        dialog.get_by_role("button", name="Eintrag speichern").click()
        expect(rows.first).to_contain_text("Erfasst · 3 mg")
        expect(rows.first).to_contain_text("10:53")
        self.view(page, "Vorlagen")
        expect(page.locator("#stock-list")).to_contain_text("27 Stück")
        page.locator("#templates").get_by_role("button", name="Einnahmeplan bearbeiten").click()
        form = page.locator("#plan-form")
        form.locator('[name="slot-time"]').first.fill("18:00")
        form.get_by_role("button", name="Änderung speichern").click()
        expect(form.locator("#plan-error")).to_contain_text("unterschiedliche Uhrzeiten")
        form.locator('[name="slot-time"]').first.fill("11:00")
        form.get_by_role("button", name="Uhrzeit entfernen").last.click()
        form.locator('[name="effective"]').fill("2025-10-10")
        form.get_by_role("button", name="Änderung speichern").click()
        expect(page.locator("#plan-dialog")).to_be_hidden()
        self.view(page, "Einnahmeplan")
        expect(rows).to_have_count(2)
        expect(rows.first).to_contain_text("08:00")

        self.day(page, "2025-10-09")
        page.locator("#schedule-history-show").check()
        self.correct(page, "4")
        expect(page.locator("#schedule-history")).to_contain_text("Erfasst · 4 mg")
        page.locator("#day-entries").get_by_role("button", name="Löschen").click()
        page.locator("#delete-form input").check()
        page.locator("#confirm-delete").click()
        expect(page.locator("#day-entries > li")).to_have_count(0)
        expect(page.locator("#schedule-history")).not_to_contain_text("Erfasst · 4 mg")
        self.day(page, "2025-10-11")
        expect(page.locator("#schedule-history")).to_contain_text("11:00")
        self.day(page, "2025-10-12")
        expect(page.locator("#schedule-history")).to_contain_text("keine Termine")
        self.view(page, "Vorlagen")
        expect(page.locator("#stock-list")).to_contain_text("30 Stück")
        page.locator("#templates").get_by_role("button", name="Einnahmeplan pausieren").click()
        expect(nav.get_by_role("button", name="Einnahmeplan")).to_be_hidden()
        self.day(page, "2025-10-09")
        expect(page.locator("#schedule-history")).to_contain_text("08:00")
        expect(page.locator("#schedule-history")).to_contain_text("Aus einem früheren Einnahmeplan")
        self.day(page, "2025-10-10")
        expect(page.locator("#schedule-history")).to_contain_text("keine Termine")

    def test_schedule_exact_past_start_delete_and_independent_future_plan(self):
        page = self.open_plugin()
        self.setup_template(page, name="Fiktiv A", unit="mg")
        self.setup_template(page, name="Fiktiv B", unit="mg")
        self.setup_schedule(page, times="05:30, 11:00", amount=("2", "1"), start="2025-09-09", name="Fiktiv A")
        self.setup_schedule(page, times="08:00", start="2025-11-01", name="Fiktiv B")
        self.day(page, "2025-09-08")
        page.locator("#schedule-history-show").check()
        rows = page.locator("#schedule-history > li")
        expect(rows.first).to_have_text("Für diesen Tag sind keine Termine geplant.")
        self.day(page, "2025-09-09")
        expect(rows).to_have_count(2)
        expect(rows.first).to_contain_text("05:30")
        expect(rows.first).to_contain_text("Nicht erfasst")
        rows.last.get_by_role("button", name="Einnahme erfassen").click()
        review = page.locator("#backdate-form")
        expect(review.locator('[name="date"]')).to_have_value("2025-09-09")
        expect(review.locator('[name="date"]')).to_be_editable()
        expect(review.locator('[name="time"]')).to_have_value("11:00")
        expect(review.locator('[name="amount"]')).to_have_value("1")
        review.locator('[name="time"]').fill("11:20")
        review.locator('[name="amount"]').fill("3")
        review.get_by_role("button", name="Eintrag speichern").click()
        expect(rows.last).to_contain_text("Erfasst · 3 mg")
        self.correct(page, "4", time="11:21")
        expect(rows.last).to_contain_text("11:21")
        expect(rows.last).to_contain_text("Erfasst · 4 mg")
        rows.first.get_by_role("button", name="Als ausgelassen markieren").click()
        page.locator("#skip-confirm").click()
        expect(rows.first).to_contain_text("Ausgelassen")

        self.view(page, "Vorlagen")
        card = page.locator("#templates > li").filter(has_text="Fiktiv A")
        before = self.records(page)
        card.get_by_role("button", name="Einnahmeplan löschen").click()
        page.locator("#plan-delete-dialog").get_by_role("button", name="Abbrechen").click()
        self.assertEqual(self.records(page), before)
        card.get_by_role("button", name="Einnahmeplan löschen").click()
        page.locator("#plan-delete-confirm").click()
        expect(card).to_contain_text("Einnahmeplan gelöscht")
        tab = page.locator('[data-view=schedule]')
        expect(tab).to_be_visible()  # The independent future-start plan is still enabled.
        self.view(page, "Einnahmeplan")
        expect(page.locator("#schedule-today")).to_contain_text("keine Termine")
        self.view(page, "Vorlagen")
        page.locator("#templates > li").filter(has_text="Fiktiv B").get_by_role(
            "button", name="Einnahmeplan pausieren").click()
        expect(tab).to_be_hidden()
        self.day(page, "2025-09-09")
        expect(rows.last).to_contain_text("Erfasst · 4 mg")
        rows.first.get_by_role("button", name="Offenlassen").click()
        expect(rows.first).to_contain_text("Nicht erfasst")
        expect(page.locator("#day-entries > li")).to_have_count(1)
        self.assertTrue(page.evaluate("document.documentElement.scrollWidth <= innerWidth"))

    def test_edit_existing_schedule_can_extend_start_into_past(self):
        page = self.open_plugin()
        self.setup_template(page, unit="mg")
        self.create_stock(page, qty="30")
        self.setup_schedule(page, times="08:00, 11:00", amount=("2", "1"))
        self.view(page, "Einnahmeplan")
        today = page.locator("#schedule-today > li")
        today.first.get_by_role("button", name="Einnahme erfassen", exact=True).click()
        review = page.locator("#backdate-form")
        review.locator('[name="time"]').fill("10:53")
        review.get_by_role("button", name="Eintrag speichern").click()
        expect(today.first).to_contain_text("Erfasst · 2 mg")
        today.last.get_by_role("button", name="Als ausgelassen markieren").click()
        page.locator("#skip-confirm").click()
        expect(today.last).to_contain_text("Ausgelassen")
        before = self.records(page)

        self.view(page, "Vorlagen")
        edit = page.locator("#templates").get_by_role("button", name="Einnahmeplan bearbeiten")
        edit.click()
        form = page.locator("#plan-form")
        start = form.locator('[name="start"]')
        effective = form.locator('[name="effective"]')
        for field in (start, effective):
            expect(field).to_have_attribute("type", "date")
            expect(field).to_have_attribute("min", "1970-01-01")
        start.fill("2025-09-09")
        expect(effective).to_have_value("2025-09-09")
        self.assertTrue(form.evaluate("form => form.checkValidity()"))
        form.get_by_role("button", name="Änderung speichern").click()
        expect(page.locator("#plan-dialog")).to_be_hidden()
        self.assertEqual([row for row in self.records(page) if ":plan:" not in row[0]],
                         [row for row in before if ":plan:" not in row[0]])
        expect(page.locator("#stock-list")).to_contain_text("28 Stück")
        self.view(page, "Einnahmeplan")
        expect(today.first).to_contain_text("Erfasst · 2 mg")
        expect(today.last).to_contain_text("Ausgelassen")

        self.view(page, "Vorlagen")
        edit.click()
        effective.fill("2025-09-10")
        form.locator('[name="slot-amount"]').first.fill("4")
        form.get_by_role("button", name="Änderung speichern").click()
        expect(page.locator("#plan-dialog")).to_be_hidden()
        self.day(page, "2025-09-08")
        page.locator("#schedule-history-show").check()
        rows = page.locator("#schedule-history > li")
        expect(rows.first).to_contain_text("keine Termine")
        self.day(page, "2025-09-09")
        expect(rows.first).to_contain_text("Geplante Menge: 2 mg")
        self.day(page, "2025-09-10")
        expect(rows.first).to_contain_text("Geplante Menge: 4 mg")
        rows.first.get_by_role("button", name="Einnahme erfassen", exact=True).click()
        expect(review.locator('[name="date"]')).to_have_value("2025-09-10")
        expect(review.locator('[name="time"]')).to_have_value("08:00")
        expect(page.locator("#day-entries > li")).to_have_count(0)
        review.locator('[name="time"]').fill("08:20")
        review.get_by_role("button", name="Eintrag speichern").click()
        expect(rows.first).to_contain_text("Erfasst · 4 mg")
        self.correct(page, "3", time="08:25")
        expect(rows.first).to_contain_text("Erfasst · 3 mg")
        expect(rows.first).to_contain_text("08:25")
        expect(page.locator("#day-entries > li")).to_have_count(1)

    def test_schedule_prefill_requires_offset_for_repeated_clock_time(self):
        page = self.open_plugin()
        page.clock.set_fixed_time("2025-10-27T08:53:20Z")
        self.setup_template(page)
        self.setup_schedule(page, times="02:30", start="2025-10-26")
        self.day(page, "2025-10-26")
        page.locator("#schedule-history-show").check()
        row = page.locator("#schedule-history > li")
        row.get_by_role("button", name="Einnahme erfassen").click()
        form = page.locator("#backdate-form")
        expect(form.locator('[name="date"]')).to_have_value("2025-10-26")
        expect(form.locator('[name="time"]')).to_have_value("02:30")
        expect(form.locator(".zone")).to_contain_text("Europe/Berlin")
        offset = form.locator('[name="offset"]')
        expect(offset).to_be_visible()
        expect(offset).to_have_value("")
        before = self.records(page)
        form.get_by_role("button", name="Eintrag speichern").click()
        expect(form.locator("#backdate-error")).to_contain_text("kommt zweimal vor")
        self.assertEqual(self.records(page), before)
        offset.select_option("3600")
        form.get_by_role("button", name="Eintrag speichern").click()
        expect(row).to_contain_text("Erfasst")
        expect(page.locator("#day-entries")).to_contain_text("UTC+01:00")

    def test_delete_last_plan_after_same_day_edit_keeps_actual_and_stock(self):
        a = self.open_plugin()
        self.setup_template(a, unit="mg")
        a.clock.set_fixed_time("2025-10-08T08:53:20Z")
        self.create_stock(a, qty="30")
        a.clock.set_fixed_time("2025-10-09T08:53:20Z")
        self.setup_schedule(a, times="08:00")
        self.view(a, "Einnahmeplan")
        a.locator("#schedule-today").get_by_role("button", name="Einnahme erfassen", exact=True).click()
        a.locator("#backdate-form").get_by_role("button", name="Eintrag speichern").click()
        expect(a.locator("#schedule-today")).to_contain_text("Erfasst · 2 mg")
        actual_records = [row for row in self.records(a) if ":intake:" in row[0]]

        b = self.open_plugin(storage_state=a.context.storage_state())
        self.view(b, "Vorlagen")
        card = b.locator("#templates")
        card.get_by_role("button", name="Einnahmeplan bearbeiten").click()
        form = b.locator("#plan-form")
        expect(form.locator('[name="effective"]')).to_have_value("2025-10-09")
        form.locator('[name="slot-time"]').fill("11:00")
        form.locator('[name="slot-amount"]').fill("1")
        form.get_by_role("button", name="Änderung speichern").click()
        expect(b.locator("#plan-dialog")).to_be_hidden()
        self.day(b, "2025-10-09")
        b.locator("#schedule-history-show").check()
        expect(b.locator("#schedule-history")).to_contain_text("Erfasst · 2 mg")
        expect(b.locator("#schedule-history")).to_contain_text("Nicht erfasst")
        expect(b.locator("#schedule-history")).to_contain_text("Aus einem früheren Einnahmeplan")
        self.view(b, "Vorlagen")
        card.get_by_role("button", name="Einnahmeplan löschen").click()
        b.locator("#plan-delete-confirm").click()
        expect(b.locator('[data-view=schedule]')).to_be_hidden()
        self.load(a, self.records(b))
        expect(a.locator('[data-view=schedule]')).to_be_hidden()
        expect(a.locator("#capture")).to_be_visible()
        self.assertEqual([row for row in self.records(a) if ":intake:" in row[0]], actual_records)
        self.view(a, "Vorlagen")
        a.locator("#stock-panel > summary").click()
        expect(a.locator("#stock-list")).to_contain_text("28 Stück")
        self.day(a, "2025-10-09")
        a.locator("#schedule-history-show").check()
        expect(a.locator("#schedule-history")).to_contain_text("Erfasst · 2 mg")

    def test_offline_scheduled_confirmations_conflict_without_double_deduction(self):
        a = self.open_plugin()
        self.setup_template(a, unit="mg")
        a.clock.set_fixed_time("2025-10-08T08:53:20Z")
        self.create_stock(a, qty="30")
        a.clock.set_fixed_time("2025-10-09T08:53:20Z")
        self.setup_schedule(a, times="08:00")
        b = self.open_plugin(storage_state=a.context.storage_state())
        for page in (a, b):
            page.context.set_offline(True)
            self.view(page, "Einnahmeplan")
            page.locator("#schedule-today").get_by_role("button", name="Einnahme erfassen", exact=True).click()
            page.locator("#backdate-form").get_by_role("button", name="Eintrag speichern").click()
            expect(page.locator("#schedule-today")).to_contain_text("Erfasst · 2 mg")
        a.context.set_offline(False)
        b.context.set_offline(False)
        records = self.records(b)
        self.load(a, records + records)
        expect(a.locator("#schedule-today")).to_contain_text("Offene Konflikte")
        self.day(a, "2025-10-09")
        expect(a.locator("#day-entries > li")).to_have_count(0)
        variants = a.locator("#conflicts .variants > li")
        expect(variants).to_have_count(2)
        variants.first.get_by_role("button", name="Diese Version übernehmen").click()
        expect(a.locator("#day-entries > li")).to_have_count(1)
        self.load(b, self.records(a))
        self.view(b, "Vorlagen")
        expect(b.locator("#stock-list")).to_contain_text("28 Stück")

    def test_busy_day_views_keep_date_and_records_on_phone_and_desktop(self):
        page = self.open_plugin()
        self.setup_template(page, "Fiktive Buchung " + "Langname" * 6, "Einheit")
        for index, amount in enumerate(("1", "2,5", "3", "0.25", "4", "5", "1,25", "8")):
            self.intake(page, amount, time=f"0{index}:05")
        self.day(page)
        page.locator("#day-entries > li").first.get_by_role("button", name="Notiz hinzufügen").click()
        page.locator("#note-form textarea").fill("Nur fiktive Notiz")
        page.locator("#note-form").get_by_role("button", name="Änderung speichern").click()
        expect(page.locator("#day-entries .note-text")).to_have_text("Nur fiktive Notiz")
        before = self.records(page)
        for width in (360, 1000):
            page.set_viewport_size({"width": width, "height": 740})
            page.get_by_role("button", name="Kompakt", exact=True).click()
            expect(page.locator("#compact-entries > li")).to_have_count(8)
            expect(page.locator("#day")).to_have_value(DATE)
            self.assertTrue(page.evaluate("document.documentElement.scrollWidth <= innerWidth"))
            page.get_by_role("button", name="Detailliert", exact=True).click()
            expect(page.locator("#day-entries > li")).to_have_count(8)
            expect(page.locator("#day-entries .note-text")).to_have_text("Nur fiktive Notiz")
            expect(page.locator("#day")).to_have_value(DATE)
        self.assertEqual(self.records(page), before)

    def test_quick_entry_two_per_day_blank_amount_edit_and_navigation(self):
        page = self.open_plugin()
        self.setup_template(page)
        clock = page.locator("#quick-clock")
        expect(clock.locator('[name="date"]')).to_have_value("2025-10-09")
        expect(clock.locator('[name="time"]')).to_have_value("10:53")
        form = self.intake(page, "0001,0000000000000000001")
        expect(page.locator("#day-entries > li")).to_have_count(1)
        expect(page.locator("#day-entries")).to_contain_text("1,0000000000000000001")
        expect(form.locator('[name="amount"]')).to_have_value("")
        self.intake(page, "0.75", time="12:05")
        expect(page.locator("#day-entries > li")).to_have_count(2)
        self.correct(page, "0,8", "2025-01-03", "08:21")
        expect(page.get_by_label("Datum anzeigen")).to_have_value("2025-01-03")
        expect(page.locator("#day-entries > li")).to_have_count(1)
        expect(page.locator("#day-entries")).to_contain_text("08:21")
        page.get_by_role("button", name="Vorheriger Tag").click()
        expect(page.get_by_label("Datum anzeigen")).to_have_value(DATE)
        expect(page.locator("#day-entries > li")).to_have_count(1)
        expect(page.locator("#day-entries")).to_contain_text("0,75")
        self.assertTrue(page.evaluate("document.documentElement.scrollWidth <= innerWidth"))

    def test_archived_and_renamed_template_keeps_history_after_restarting_browser_context(self):
        page = self.open_plugin()
        card = self.setup_template(page)
        self.intake(page)
        expect(page.locator("#day-entries > li")).to_have_count(1)
        self.view(page, "Vorlagen")
        card.get_by_role("button", name="Umbenennen").click()
        editor = page.get_by_role("dialog")
        editor.get_by_label("Name", exact=True).fill("Fiktiv B")
        editor.get_by_role("button", name="Änderung speichern").click()
        updated = page.locator("#templates > li").filter(has_text="Fiktiv B")
        expect(updated).to_have_count(1)
        updated.get_by_role("button", name="Archivieren").click()
        expect(updated).to_contain_text("Archiviert")
        expect(page.locator("#quick-fields button[type=submit]")).to_be_disabled()
        expect(page.locator("#day-entries")).to_contain_text("Fiktiv A")
        state = page.context.storage_state()
        page.close()
        after = self.open_plugin(storage_state=state)
        self.day(after)
        expect(after.locator("#day-entries")).to_contain_text("0,25 Testeinheiten")
        self.correct(after, "1,125")
        expect(after.locator("#day-entries")).to_contain_text("1,125 Testeinheiten")
        self.view(after, "Vorlagen")
        after.get_by_role("button", name="Reaktivieren").click()
        expect(after.locator('#quick-template option').last).to_have_text("Fiktiv B · Testeinheiten")
        expect(after.locator('#add-intake [name="amount"]')).to_have_value("")

    def test_offline_corrections_conflict_resolve_and_keep_identical_history(self):
        a = self.open_plugin()
        b = self.open_plugin(timezone="America/Los_Angeles")
        self.setup_template(a)
        self.intake(a)
        expect(a.locator("#day-entries > li")).to_have_count(1)
        self.load(b, self.records(a))
        self.day(b)
        expect(b.locator("#day-entries")).to_contain_text("Europe/Berlin")
        a.context.set_offline(True)
        b.context.set_offline(True)
        self.correct(a, "0,5")
        self.correct(b, "1.0", "2025-01-03", "10:35")
        expect(a.locator("#day-entries")).to_contain_text("0,5 Testeinheiten")
        expect(b.locator("#day-entries")).to_contain_text("1 Testeinheiten")
        ua, ub = self.records(a), self.records(b)
        for page, incoming in ((a, ub), (b, ua)):
            page.context.set_offline(False)
            self.load(page, incoming + incoming)
            expect(page.locator("#conflicts > li")).to_have_count(1)
            expect(page.locator("#day-entries > li")).to_have_count(0)
            expect(page.get_by_role("button", name="Diese Version übernehmen")).to_have_count(2)
            expect(page.locator("#conflicts .variants")).to_contain_text("03.01.2025")
            expect(page.locator("#period-rows > li dd").last).to_have_text("Offen")
        a.get_by_role("button", name="Kompakt", exact=True).click()
        expect(a.locator("#compact-conflicts")).to_contain_text("Offene Konflikte (1)")
        expect(a.locator("#compact-entries > li")).to_have_count(0)
        expect(a.locator("#conflicts-section")).to_be_hidden()
        a.get_by_role("button", name="In der Detailansicht auflösen").click()
        expect(a.locator("#conflicts-heading")).to_be_focused()
        expect(a.locator("#day")).to_have_value(DATE)
        selected = a.locator(".variants > li").filter(has_text="0,5 Testeinheiten")
        selected.get_by_role("button", name="Diese Version übernehmen").click()
        expect(a.locator("#conflicts-section")).to_be_hidden()
        self.load(b, self.records(a))
        self.day(b)
        for page in (a, b):
            expect(page.locator("#conflicts-section")).to_be_hidden()
            expect(page.locator("#day-entries > li")).to_have_count(1)
            expect(page.locator("#day-entries")).to_contain_text("0,5 Testeinheiten")
            page.locator("#day-entries summary").click()
            expect(page.locator("#day-entries .history > li")).to_have_count(4)
            expect(page.locator("#day-entries .history")).to_contain_text("Aufgelöste Versionen")
            expect(page.locator("#period-rows > li dd").last).to_have_text("+0,5")

    def test_partial_sync_import_is_blocked_and_legacy_namespace_is_ignored(self):
        a = self.open_plugin()
        self.setup_template(a)
        self.intake(a)
        self.correct(a, "0,5")
        records = self.records(a)
        root = next(record for record in records if ":intake:" in record[0]
                    and not json.loads(record[1])["parents"])
        legacy = [["test-entry:v1:" + "1" * 32, '{"kind":"synthetic","createdAt":"2000-01-01T00:00:00Z"}']]
        legacy += [[key.replace("log:v1:", "m2:v1:"), data] for key, data in records]
        b = self.open_plugin()
        self.load(b, legacy + [record for record in records if record != root])
        self.day(b)
        expect(b.locator("#load-status")).to_contain_text("Daten sind unvollständig")
        expect(b.locator("#quick-fields button[type=submit]")).to_be_disabled()
        expect(b.locator("#day-entries > li")).to_have_count(0)
        expect(b.locator("#period-rows > li")).to_have_count(0)
        self.load(b, [root])
        expect(b.locator("#day-entries > li")).to_have_count(1)
        expect(b.locator("#day-entries")).to_contain_text("0,5 Testeinheiten")
        expect(b.locator("#load-status")).to_be_empty()
        self.assertEqual(b.evaluate("testHost.writes.length"), 0)

    def test_mobile_calendar_and_browsable_comparison_periods(self):
        page = self.open_plugin(timezone="Pacific/Auckland")
        page.set_viewport_size({"width": 320, "height": 700})
        self.setup_template(page)
        for date, value in (("2025-01-24", "0,25"), ("2025-01-31", "0,4"), ("2025-02-01", "0,3")):
            self.intake(page, value, date, "00:15")
            expect(page.get_by_label("Datum anzeigen")).to_have_value(date)

        self.view(page, "Verlauf")
        page.locator("#calendar-panel > summary").click()
        expect(page.locator("#calendar-month")).to_have_text("Februar 2025")
        expect(page.locator("#calendar th").first).to_have_text("Mo")
        expect(page.locator('#calendar [data-day="2025-02-01"]')).to_have_attribute(
            "aria-label", "01.02.2025, 1 Eintrag")
        page.get_by_role("button", name="Voriger Kalendermonat").click()
        expect(page.locator("#calendar-month")).to_have_text("Januar 2025")
        page.get_by_role("button", name="31.01.2025, 1 Eintrag", exact=True).click()
        expect(page.locator("#day-detail-heading")).to_have_text("Einträge am 31.01.2025")
        expect(page.locator("#day-entries time")).to_have_attribute("datetime", "2025-01-30T11:15:00.000Z")
        expect(page.locator("#period-range")).to_have_text("Woche · 27.01.2025 bis 02.02.2025")
        expect(page.locator("#period-baseline")).to_have_text("Vorwoche · 20.01.2025 bis 26.01.2025")
        self.assertEqual(page.locator("#period-rows dd").all_inner_texts(), ["0,7", "0,25", "+0,45"])

        self.view(page, "Vergleiche")
        page.get_by_role("button", name="Monat", exact=True).click()
        expect(page.locator("#period-range")).to_have_text("Monat · 01.01.2025 bis 31.01.2025")
        expect(page.locator("#period-baseline")).to_have_text("Vormonat · 01.12.2024 bis 31.12.2024")
        self.assertEqual(page.locator("#period-rows dd").all_inner_texts(), ["0,65", "Nichts erfasst", "+0,65"])
        page.get_by_role("button", name="Nächster Zeitraum").click()
        expect(page.locator("#period-range")).to_have_text("Monat · 01.02.2025 bis 28.02.2025")
        self.assertEqual(page.locator("#period-rows dd").all_inner_texts(), ["0,3", "0,65", "−0,35"])
        expect(page.get_by_label("Datum anzeigen")).to_have_value("2025-01-31")
        self.assertTrue(page.evaluate("document.documentElement.scrollWidth <= innerWidth"))

    def test_missing_or_rejected_host_capability_blocks_writes(self):
        for setup in ("delete PluginAPI.listSyncedDataKeys;", "delete PluginAPI.loadSyncedData;",
                      "delete PluginAPI.persistDataSynced;", "testHost.rejectList = true;"):
            with self.subTest(setup=setup):
                page = self.open_plugin(setup)
                expect(page.locator("#load-status")).to_contain_text("Speichern gesperrt")
                expect(page.locator("#quick-fields button[type=submit]")).to_be_disabled()
                expect(page.locator("#template-fields button")).to_be_disabled()
                self.assertEqual(page.evaluate("testHost.writes.length"), 0)

    def test_amount_time_and_dst_validation(self):
        page = self.open_plugin()
        self.setup_template(page)
        for value in ("0", "-1", "1.000,5", "1e4"):
            self.intake(page, value)
            expect(page.locator("#quick-error")).to_contain_text(re.compile("positiv|größer"))
        for date, time, error in (("2025-03-30", "02:30", "gibt es"),
                                  ("2026-03-30", "12:00", "Zukunft")):
            self.intake(page, "1", date, time)
            expect(page.locator("#quick-error")).to_contain_text(error)
        page.clock.set_fixed_time("2025-12-06T12:00:00Z")
        form = self.intake(page, "1", "2025-10-26", "02:30")
        expect(page.locator("#quick-error")).to_contain_text("zweimal")
        form.get_by_label("Welche Uhrzeit ist gemeint?").select_option("3600")
        form.get_by_role("button", name="Eintrag speichern").click()
        expect(page.locator("#day-entries time")).to_have_attribute("datetime", "2025-10-26T01:30:00.000Z")

    def test_uncertain_write_retry_has_identical_key_and_payload(self):
        page = self.open_plugin()
        self.setup_template(page)
        page.evaluate("testHost.defer=true; testHost.rejectWrite=true;")
        self.intake(page)
        expect(page.locator("#write-status")).to_contain_text("ohne Bestätigung")
        expect(page.locator("#day-entries > li")).to_have_count(0)
        expect(page.locator("#quick-fields button[type=submit]")).to_be_disabled()
        page.evaluate("testHost.defer=false; testHost.rejectWrite=false;")
        page.get_by_role("button", name="Schreibauftrag wiederholen").click()
        expect(page.locator("#day-entries > li")).to_have_count(1)
        expect(page.locator("#write-status")).to_contain_text("lokalen Host sichtbar")
        writes = page.evaluate("testHost.writes")
        self.assertEqual(len(writes), 3)
        self.assertEqual(writes[-1], writes[-2])


    def delete(self, page, cancel=False):
        self.view(page, "Verlauf")
        page.get_by_role("button", name="Löschen", exact=True).click()
        dialog = page.get_by_role("dialog", name="Einnahme löschen?")
        description = dialog.locator("#delete-entry")
        expect(description).to_contain_text("Fiktiv A")
        expect(description).to_contain_text("0,25 Testeinheiten")
        expect(description).to_contain_text("02.01.2025")
        expect(dialog.get_by_role("button", name="Einnahme löschen", exact=True)).to_be_disabled()
        if cancel:
            dialog.get_by_role("button", name="Abbrechen").click()
        else:
            dialog.get_by_role("checkbox").check()
            dialog.get_by_role("button", name="Einnahme löschen", exact=True).click()
        expect(dialog).not_to_be_visible()
        expect(page.locator("#reload")).to_be_enabled()

    def test_delete_confirmation_calendar_period_sync_and_local_restart(self):
        a = self.open_plugin()
        self.setup_template(a)
        self.intake(a)
        original = self.records(a)
        self.delete(a, cancel=True)
        expect(a.locator("#day-entries > li")).to_have_count(1)
        self.delete(a)
        expect(a.locator("#write-status")).to_contain_text("Einnahme gelöscht")
        self.day(a)
        expect(a.locator("#day-entries > li")).to_have_count(0)
        a.locator("#calendar-panel > summary").click()
        expect(a.locator('#calendar [data-day="2025-01-02"]')).to_have_attribute("aria-label", "02.01.2025, 0 Einträge")
        self.view(a, "Vergleiche")
        expect(a.locator("#period-rows > li")).to_have_count(0)
        b = self.open_plugin()
        self.load(b, self.records(a) + original)
        self.day(b)
        expect(b.locator("#day-entries > li")).to_have_count(0)
        backup = b.context.storage_state()
        b.close()
        restarted = self.open_plugin(storage_state=backup)
        self.load(restarted, original)
        self.day(restarted)
        expect(restarted.locator("#day-entries > li")).to_have_count(0)
        restarted.locator("#deleted-panel > summary").click()
        restarted.locator("#deleted-entries li details > summary").click()
        expect(restarted.locator("#deleted-entries .history > li")).to_have_count(2)

    def test_offline_delete_against_correction_requires_explicit_resolution(self):
        a, b = self.open_plugin(), self.open_plugin()
        self.setup_template(a)
        self.intake(a)
        self.load(b, self.records(a))
        self.day(b)
        a.context.set_offline(True)
        b.context.set_offline(True)
        self.delete(a)
        self.correct(b, "0,75", "2025-01-06")
        older_b = self.records(b)
        for page in (a,b):
            page.context.set_offline(False)
        self.load(a, older_b)
        self.day(a)
        expect(a.locator("#conflicts > li")).to_have_count(1)
        expect(a.get_by_role("button", name="Löschung übernehmen")).to_be_visible()
        self.view(a, "Vergleiche")
        expect(a.locator("#period-rows dd").last).to_have_text("Offen")
        self.view(a, "Verlauf")
        a.get_by_role("button", name="Löschung übernehmen").click()
        self.load(b, self.records(a))
        self.load(b, older_b)
        self.day(b, "2025-01-06")
        expect(b.locator("#day-entries > li")).to_have_count(0)
        expect(b.locator("#conflicts > li")).to_have_count(0)
        b.locator("#deleted-panel > summary").click()
        b.locator("#deleted-entries li details > summary").click()
        expect(b.locator("#deleted-entries .history > li")).to_have_count(4)

    def test_mobile_capture_defaults_focus_and_long_template(self):
        page = self.open_plugin()
        self.setup_template(page, "Medikament " + "L" * 65, "Einheit")
        self.setup_template(page, "Zweites", "Einheit")
        self.view(page, "Erfassen")
        expect(page.locator("#capture")).to_be_visible()
        expect(page.locator("#journal")).to_be_hidden()
        page.locator("#quick-template").select_option(label="Medikament " + "L" * 65 + " · Einheit")
        amount = page.locator('#add-intake [name="amount"]')
        expect(amount).to_be_focused()
        expect(amount).to_have_attribute("inputmode", "decimal")
        page.clock.set_fixed_time("2025-10-09T09:57:20Z")
        amount.fill("0,3")
        page.get_by_role("button", name="Eintrag speichern").click()
        expect(page.locator("#write-status")).to_contain_text("Einnahme gespeichert")
        expect(amount).to_have_value("")
        self.view(page, "Verlauf")
        expect(page.locator("#day-entries time")).to_have_attribute("datetime", "2025-10-09T09:57:00.000Z")
        self.assertTrue(page.evaluate("document.documentElement.scrollWidth <= innerWidth"))


    def test_just_saved_then_undo_and_reject_changed_revision(self):
        page = self.open_plugin()
        self.setup_template(page)
        self.intake(page)
        expect(page.locator("#recent-value")).to_contain_text("Fiktiv A · 0,25 Testeinheiten")
        expect(page.locator("#recent-value")).to_contain_text("02.01.2025 · 12:04")
        expect(page.locator("#recent-state")).to_contain_text("Lokal sichtbar")
        page.get_by_role("button", name="Rückgängig", exact=True).click()
        dialog = page.get_by_role("dialog", name="Erfassung rückgängig machen?")
        expect(dialog.get_by_role("button", name="Einnahme löschen", exact=True)).to_be_disabled()
        dialog.get_by_role("checkbox").check()
        dialog.get_by_role("button", name="Einnahme löschen", exact=True).click()
        expect(page.locator("#recent-intake")).to_be_hidden()
        expect(page.locator("#write-status")).to_contain_text("Einnahme gelöscht")
        self.intake(page)
        page.get_by_role("button", name="Rückgängig", exact=True).click()
        parent = next(json.loads(data) for key, data in reversed(self.records(page))
                      if ":intake:" in key and not json.loads(data)["parents"])
        edited = {**parent, "revisionId": "b"*32, "parents": [parent["revisionId"]],
                  "value": {**parent["value"], "amount": "0.5"}}
        page.evaluate("records => testHost.apply(records)",
                      [[f'log:v1:intake:{parent["entityId"]}:' + "b"*32, json.dumps(edited)]])
        dialog.get_by_role("checkbox").check()
        dialog.get_by_role("button", name="Einnahme löschen", exact=True).click()
        expect(dialog.locator("#delete-error")).to_contain_text("andere Versionen")
        dialog.get_by_role("button", name="Abbrechen").click()
        self.day(page)
        expect(page.locator("#day-entries")).to_contain_text("0,5 Testeinheiten")
        expect(page.locator("#day-entries > li")).to_have_count(1)

    def test_fair_running_month_uses_local_day_and_explicit_cutoff(self):
        page = self.open_plugin(timezone="Europe/Berlin")
        page.clock.set_fixed_time("2025-03-30T22:30:00Z")
        self.setup_template(page)
        for date, amount in (("2025-02-28","1"),("2025-03-28","2"),("2025-03-30","9")):
            self.intake(page, amount, date, "12:00")
        self.view(page, "Vergleiche")
        page.get_by_role("button", name="Aktuell", exact=True).click()
        page.get_by_role("button", name="Monat", exact=True).click()
        expect(page.locator("#period-range")).to_contain_text("01.03.2025 bis 28.03.2025")
        expect(page.locator("#period-baseline")).to_contain_text("01.02.2025 bis 28.02.2025")
        expect(page.locator("#period-basis")).to_contain_text("weniger Tage")
        self.assertEqual(page.locator("#period-rows dd").all_inner_texts(), ["2", "1", "+1"])

    def export_fixture(self):
        records = []
        names = ["Äther Fiktiv Ω Б " + "Langwort" * 6, "Archiv Ö Fiktiv", "Ausgeschlossen"]
        def add(kind, identifier, revision, parents, value):
            entity = f"{identifier:032x}"
            rev_id = f"{revision:032x}"
            data = {"schema": 1, "type": kind, "entityId": entity, "revisionId": rev_id,
                    "parents": [f"{p:032x}" for p in parents], "revisedAt": "2025-01-06T09:00:00.000Z",
                    "value": value}
            records.append([f"log:v1:{kind}:{entity}:{rev_id}", json.dumps(data)])
        for n, name in enumerate(names, 1):
            add("template", n, n, [], {"name": name, "unit": "Prüfeinheit", "hidden": n == 2})
        def value(template, date, time, amount):
            return {"templateId": f"{template:032x}", "name": names[template-1], "unit": "Prüfeinheit",
                    "amount": amount, "when":{"date":date, "time":time, "zone":"UTC", "offsetSeconds":0,
                                             "instant":date+"T"+time+":00.000Z"}}
        for j in range(64):
            add("intake", 100+j, 100+j, [], value(1, "2025-01-02", f"10:{j//2:02d}", f"{j+1}.001"))
        add("intake", 201,201,[], value(1,"2025-01-01","08:00","301"))
        add("intake", 202,202,[], value(2,"2025-01-03","09:00","302"))
        add("intake", 203,203,[], value(3,"2025-01-02","09:00","303"))
        add("intake", 204,204,[], value(1,"2024-12-31","09:00","304"))
        add("intake", 205,205,[], value(2,"2025-01-04","09:00","305"))
        removed=value(1,"2025-01-02","09:00","306")
        add("intake",206,206,[],removed)
        add("intake",206,207,[206],{k:v for k,v in removed.items() if k!="amount"} | {"deleted":True})
        return records, names

    def test_pdf_one_or_two_of_three_with_archived_dates_unicode_and_pages(self):
        page = self.open_plugin()
        records, names = self.export_fixture()
        self.load(page, records)
        self.view(page, "Export")
        page.get_by_label("Von", exact=True).fill("2025-01-01")
        page.get_by_label("Bis einschließlich").fill("2025-01-03")
        page.get_by_role("checkbox", name=re.compile("^Äther")).check()
        for include_archive in (False, True):
            if include_archive:
                page.get_by_role("checkbox", name=re.compile("^Archiv Ö.*Archiviert")).check()
            expect(page.locator("#export-preview")).to_contain_text(str(66 if include_archive else 65))
            page.get_by_role("button", name="PDF erstellen").click()
            with page.expect_download(timeout=15000) as capture:
                page.get_by_role("link", name="PDF speichern").click()
            download = capture.value
            self.assertEqual(download.suggested_filename, "einnahmeprotokoll.pdf")
            with tempfile.TemporaryDirectory() as directory:
                file = Path(directory) / "bericht.pdf"
                download.save_as(file)
                output = subprocess.check_output(["pdftotext", "-layout", str(file), "-"], text=True)
                info = subprocess.check_output(["pdfinfo", str(file)], text=True)
            self.assertIn("Äther Fiktiv Ω Б", output)
            self.assertIn("01.01.2025", output)
            self.assertIn("301 Prüfeinheit", output)
            self.assertIn("64,001 Prüfeinheit", output)
            self.assertEqual(re.findall(r"\b(\d+),001 Prüfeinheit", output),
                             [str(n) for n in range(1, 65)])
            self.assertGreaterEqual(output.count("Datum und Uhrzeit"), 2)
            self.assertNotIn("Author:", info)
            for value in ("Ausgeschlossen", "303 Prüfeinheit", "304 Prüfeinheit",
                          "305 Prüfeinheit", "306 Prüfeinheit", "Versionsverlauf"):
                self.assertNotIn(value, output)
            self.assertEqual("Archiv Ö Fiktiv" in output, include_archive)
            self.assertEqual("302 Prüfeinheit" in output, include_archive)
        page.get_by_label("Bis einschließlich").fill("2024-12-01")
        expect(page.get_by_role("link", name="PDF speichern")).to_be_hidden()

    def test_export_blocks_relevant_conflict_but_allows_unrelated_selection(self):
        page = self.open_plugin()
        records, _ = self.export_fixture()
        base = json.loads(next(data for key,data in records if ":intake:" in key and
                               json.loads(data)["value"].get("amount") == "306"))
        other = {**base, "parents":[base["revisionId"]], "revisionId":"f"*32}
        records.append(("log:v1:intake:"+base["entityId"]+":"+"f"*32, json.dumps(other)))
        self.load(page, records)
        self.view(page, "Export")
        page.get_by_label("Von", exact=True).fill("2025-01-01")
        page.get_by_label("Bis einschließlich").fill("2025-01-03")
        page.get_by_role("checkbox",name=re.compile("^Äther")).check()
        expect(page.locator("#export-preview")).to_contain_text("offene Konflikte")
        expect(page.get_by_role("button",name="PDF erstellen")).to_be_disabled()
        page.get_by_role("checkbox",name=re.compile("^Äther")).uncheck()
        page.get_by_role("checkbox",name=re.compile("^Archiv Ö")).check()
        expect(page.get_by_role("button",name="PDF erstellen")).to_be_enabled()
        page.evaluate("testHost.extraKeys.push('log:v1:beschädigt')")
        self.load(page)
        expect(page.locator("#export-preview")).to_contain_text("unvollständig")
        expect(page.get_by_role("button",name="PDF erstellen")).to_be_disabled()

    def create_stock(self, page, name="Fiktiv Packung", strength="1", qty="300", threshold="298"):
        self.view(page, "Vorlagen")
        panel = page.locator("#stock-panel")
        if panel.get_attribute("open") is None:
            panel.locator(":scope > summary").click()
        form = page.locator("#add-stock")
        for field, value in (("name", name), ("unit", "mg"), ("strength", strength),
                             ("qty", qty), ("threshold", threshold)):
            form.locator(f'[name="{field}"]').fill(value)
        form.locator('[name="upgraded"]').check()
        form.get_by_role("button", name="Bestand anlegen").click()
        expect(page.locator("#stock-list")).to_contain_text(name)
        expect(page.locator("#reload")).to_be_enabled()

    def undo(self, page):
        page.get_by_role("button", name="Rückgängig", exact=True).click()
        dialog = page.get_by_role("dialog", name="Erfassung rückgängig machen?")
        dialog.get_by_role("checkbox").check()
        dialog.get_by_role("button", name="Einnahme löschen", exact=True).click()
        expect(page.locator("#write-status")).to_contain_text("Einnahme gelöscht")

    def stock_event(self, page, action, number):
        card = page.locator("#stock-list > li").first
        card.locator("select").select_option(action)
        card.locator("input").fill(number)
        card.get_by_role("button", name="Bestandsaktion speichern").click()
        expect(page.locator("#reload")).to_be_enabled()

    def capture_now(self, page, amount):
        self.view(page, "Erfassen")
        page.locator('#add-intake [name="amount"]').fill(amount)

    def save_capture(self, page):
        page.get_by_role("button", name="Eintrag speichern").click()
        expect(page.locator("#reload")).to_be_enabled()

    def test_stock_optional_adjustment_recount_refill_threshold_and_last(self):
        page = self.open_plugin()
        self.setup_template(page, unit="mg")
        self.intake(page, "4")
        self.create_stock(page)
        card = page.locator("#stock-list > li").first
        expect(card).to_contain_text("300 Stück")
        self.capture_now(page, "3")
        expect(page.locator("#last-intake")).to_contain_text("4 mg")
        expect(page.locator("#quick-stock p")).to_contain_text("297 Stück")
        self.save_capture(page)
        expect(page.locator("#last-intake")).to_contain_text("3 mg")
        expect(page.locator("#stock-notice")).to_contain_text("297 Stück")
        self.assertTrue(page.evaluate("document.documentElement.scrollWidth <= innerWidth"))
        expect(page.locator('#add-intake [name="amount"]')).to_have_value("")
        self.view(page, "Verlauf")
        self.correct(page, "5")
        self.view(page, "Vorlagen")
        expect(card).to_contain_text("295 Stück")
        self.stock_event(page, "refill", "2")
        expect(card).to_contain_text("297 Stück")
        self.stock_event(page, "settings", "")
        self.view(page, "Erfassen")
        expect(page.locator("#stock-notice")).to_be_hidden()
        page.clock.set_fixed_time("2025-10-09T08:53:35Z")
        self.capture_now(page, "400")
        expect(page.locator("#quick-stock p")).to_contain_text("-103 Stück")
        self.save_capture(page)
        expect(page.locator("#stock-notice")).to_contain_text("-103 Stück")
        expect(page.locator("#last-intake")).to_contain_text("400 mg")
        self.undo(page)
        self.view(page, "Vorlagen")
        expect(card).to_contain_text("297 Stück")
        self.stock_event(page, "count", "20")
        expect(card).to_contain_text("20 Stück")
        state = page.context.storage_state()
        page2 = self.open_plugin(storage_state=state)
        self.view(page2, "Vorlagen")
        page2.locator("#stock-panel > summary").click()
        expect(page2.locator("#stock-list")).to_contain_text("20 Stück")
        self.view(page2, "Verlauf")
        self.correct(page2, "6")
        self.view(page2, "Vorlagen")
        expect(page2.locator("#stock-list")).to_contain_text("Bestand abgleichen")
        self.stock_event(page2, "count", "19")
        expect(page2.locator("#stock-list")).to_contain_text("19 Stück")

    def test_stock_concurrent_count_correction_and_delete(self):
        a = self.open_plugin()
        self.setup_template(a, unit="mg")
        self.create_stock(a, qty="30")
        self.capture_now(a, "3")
        self.save_capture(a)
        b = self.open_plugin(storage_state=a.context.storage_state())
        self.view(a, "Vorlagen")
        self.stock_event(a, "count", "25")
        self.correct(b, "5")
        self.load(a, self.records(b))
        expect(a.locator("#stock-list")).to_contain_text("Bestand abgleichen")
        self.load(b, self.records(a))
        self.view(b, "Vorlagen")
        b.locator("#stock-panel > summary").click()
        self.stock_event(a, "count", "26")
        self.stock_event(b, "count", "24")
        self.load(a, self.records(b))
        expect(a.locator("#stock-list")).to_contain_text("Konkurrierende Versionen")
        self.stock_event(a, "count", "23")
        self.load(b, self.records(a))
        expect(b.locator("#stock-list")).to_contain_text("23 Stück")
        self.capture_now(a, "4")
        self.save_capture(a)
        self.load(b, self.records(a))
        self.correct(b, "6", current_amount="4 mg")
        self.undo(a)
        self.load(a, self.records(b))
        expect(a.locator("#last-intake")).to_contain_text("Versionskonflikt")
        self.view(a, "Vorlagen")
        expect(a.locator("#stock-list")).to_contain_text("Bestand abgleichen")
        self.view(a, "Verlauf")
        a.get_by_role("button", name="Löschung übernehmen").click()
        expect(a.locator("#conflicts-section")).to_be_hidden()
        self.view(a, "Vorlagen")
        expect(a.locator("#stock-list")).to_contain_text("23 Stück")

    def test_effect_template_snapshots_history_edits_sync_and_pdf(self):
        page = self.open_plugin()
        self.setup_template(page, name="Fiktiv Fenster")
        self.intake(page, "1")
        self.day(page)
        expect(page.locator("#day-entries")).not_to_contain_text("Geschätztes Wirkfenster")
        dialog = page.locator("#effect-form")

        def configure(scope, delay, duration):
            scope.get_by_role("button", name="Wirkfenster bearbeiten").click()
            dialog.locator('[name="delay"]').fill(delay)
            dialog.locator('[name="duration"]').fill(duration)
            dialog.get_by_role("button", name="Änderung speichern").click()
            expect(page.locator("#effect-dialog")).to_be_hidden()

        self.view(page, "Vorlagen")
        templates = page.locator("#templates")
        templates.get_by_role("button", name="Wirkfenster bearbeiten").click()
        dialog.locator('[name="delay"]').fill("-1")
        dialog.locator('[name="duration"]').fill("40")
        dialog.get_by_role("button", name="Änderung speichern").click()
        expect(dialog.locator("#effect-error")).to_contain_text("ganzen Minuten")
        dialog.get_by_role("button", name="Abbrechen").click()

        configure(templates, "20", "40")
        self.intake(page, "2", time="23:50")
        expect(page.locator("#capture input[name=delay]")).to_have_count(0)
        self.view(page, "Vorlagen")
        configure(templates, "5", "10")
        self.intake(page, "3")
        self.view(page, "Vorlagen")
        configure(templates, "", "")
        self.intake(page, "4")
        self.day(page)
        cards = page.locator("#day-entries > li")
        card = lambda amount: cards.filter(has_text=amount + " Testeinheiten")
        expect(card("1")).not_to_contain_text("Geschätztes Wirkfenster")
        expect(card("2")).to_contain_text("03.01.2025 · 00:10 – 03.01.2025 · 00:50")
        expect(card("3")).to_contain_text("12:09 – 12:19")
        expect(card("4")).not_to_contain_text("Geschätztes Wirkfenster")
        self.correct(page, "2", time="22:00", current_amount="2 Testeinheiten")
        expect(card("2")).to_contain_text("22:20 – 23:00")
        configure(card("1"), "0", "15")
        expect(card("1")).to_contain_text("12:04 – 12:19")
        configure(card("1"), "10", "20")
        expect(card("1")).to_contain_text("12:14 – 12:34")
        configure(card("1"), "", "")
        expect(card("1")).not_to_contain_text("Geschätztes Wirkfenster")

        other = self.open_plugin(german=False)
        self.load(other, self.records(page))
        other.get_by_role("button", name="History", exact=True).click()
        other.get_by_label("Show date").fill(DATE)
        expect(other.locator("#day-entries")).to_contain_text("Estimated effect window")
        expect(other.locator("#day-entries")).to_contain_text("Based on your inputs")
        self.assertTrue(other.evaluate("document.documentElement.scrollWidth <= innerWidth"))
        other.get_by_role("button", name="Export", exact=True).click()
        other.get_by_label("From", exact=True).fill(DATE)
        other.get_by_label("Through (inclusive)").fill(DATE)
        other.get_by_role("checkbox", name="Fiktiv Fenster · Testeinheiten").check()
        other.get_by_role("button", name="Create PDF").click()
        with other.expect_download() as download:
            other.get_by_role("link", name="Save PDF").click()
        output = subprocess.check_output(["pdftotext", str(download.value.path()), "-"], text=True)
        self.assertIn("Fiktiv Fenster", output)
        self.assertNotIn("Estimated effect window", output)
        self.assertNotIn("22:20", output)
        expect(other.locator("#print-report")).not_to_contain_text("22:20")

    def test_history_note_sync_edit_remove_and_no_export_leak(self):
        page = self.open_plugin()
        self.setup_template(page, unit="mg")
        self.create_stock(page)
        self.capture_now(page, "2")
        self.save_capture(page)
        expect(page.locator("#capture textarea")).to_have_count(0)
        self.view(page, "Vorlagen")
        self.stock_event(page, "count", "298")
        self.view(page, "Verlauf")
        source_note = "Fiktiver Grund <b>TEST</b>\nZweite Zeile"
        page.get_by_role("button", name="Notiz hinzufügen").click()
        note = page.locator("#note-form textarea")
        note.fill(source_note)
        page.locator("#note-form").get_by_role("button", name="Änderung speichern").click()
        expect(page.locator("#day-entries .note-text")).to_have_text(source_note)
        expect(page.locator("#day-entries b")).to_have_count(0)
        self.view(page, "Vorlagen")
        expect(page.locator("#stock-list")).to_contain_text("298 Stück")
        expect(page.locator("#stock-list")).not_to_contain_text("Bestand abgleichen")

        other = self.open_plugin(storage_state=page.context.storage_state())
        self.view(other, "Verlauf")
        expect(other.locator("#day-entries .note-text")).to_have_text(source_note)
        other.get_by_role("button", name="Notiz bearbeiten").click()
        newer = "Fiktive Ersatznotiz"
        other.locator("#note-form textarea").fill(newer)
        other.locator("#note-form").get_by_role("button", name="Änderung speichern").click()
        expect(other.locator("#day-entries .note-text")).to_have_text(newer)

        self.view(other, "Export")
        other.get_by_label("Von", exact=True).fill("2025-10-09")
        other.get_by_label("Bis einschließlich").fill("2025-10-09")
        other.get_by_role("checkbox", name="Fiktiv A · mg").check()
        other.get_by_role("button", name="PDF erstellen").click()
        with other.expect_download() as download:
            other.get_by_role("link", name="PDF speichern").click()
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "test.pdf"
            download.value.save_as(path)
            output = subprocess.check_output(["pdftotext", str(path), "-"], text=True)
        self.assertIn("Fiktiv A", output)
        self.assertNotIn(newer, output)
        self.assertNotIn("Fiktiver Grund", output)
        expect(other.locator("#print-report")).not_to_contain_text(newer)

        self.view(other, "Verlauf")
        other.get_by_role("button", name="Notiz bearbeiten").click()
        other.locator("#note-form textarea").fill("")
        other.locator("#note-form").get_by_role("button", name="Änderung speichern").click()
        expect(other.get_by_role("button", name="Notiz hinzufügen")).to_be_visible()
        self.load(page, self.records(other))
        self.view(page, "Verlauf")
        expect(page.locator("#day-entries .note-text")).to_have_count(0)
        self.assertTrue(page.evaluate("document.documentElement.scrollWidth <= innerWidth"))

    def test_stock_edit_stable_history_archive_wins_over_offline_refill(self):
        page = self.open_plugin()
        self.setup_template(page, unit="mg")
        self.create_stock(page)
        stock_id = next(json.loads(data)["entityId"] for key, data in self.records(page) if ":stock:" in key)
        card = page.locator("#stock-list > li")
        edit = page.locator("#stock-edit-form")
        card.get_by_role("button", name="Bestand bearbeiten").click()
        edit.locator('[name="strength"]').fill("2")
        edit.locator('[name="qty"]').fill("20")
        edit.get_by_role("button", name="Änderung speichern").click()
        expect(card).to_contain_text("20 Stück")
        self.capture_now(page, "4")
        self.save_capture(page)
        self.view(page, "Vorlagen")
        expect(card).to_contain_text("18 Stück")
        card.get_by_role("button", name="Bestand bearbeiten").click()
        for field in ("template", "strength", "unit"):
            expect(edit.locator(f'[name="{field}"]')).to_be_disabled()
        edit.locator('[name="name"]').fill("Fiktiv korrigiert")
        edit.locator('[name="threshold"]').fill("19")
        edit.get_by_role("button", name="Änderung speichern").click()
        expect(card).to_contain_text("Fiktiv korrigiert")
        expect(card).to_contain_text("18 Stück")
        expect(card).to_contain_text("weniger als 19")
        self.assertEqual({json.loads(data)["entityId"] for key, data in self.records(page) if ":stock:" in key}, {stock_id})

        other = self.open_plugin(storage_state=page.context.storage_state())
        self.view(other, "Vorlagen")
        other.locator("#stock-panel > summary").click()
        self.stock_event(other, "refill", "5")
        before = self.records(page)
        card.get_by_role("button", name="Bestand löschen").click()
        delete = page.locator("#stock-delete-form")
        delete.get_by_role("button", name="Abbrechen").click()
        self.assertEqual(self.records(page), before)
        card.get_by_role("button", name="Bestand löschen").click()
        delete.get_by_role("button", name="Bestand löschen").click()
        expect(card).to_have_count(0)
        self.load(page, self.records(other))
        expect(card).to_have_count(0)
        expect(page.locator("#archived-stock")).to_be_visible()
        self.load(other, self.records(page))
        expect(other.locator("#stock-list > li")).to_have_count(0)

        self.view(page, "Erfassen")
        expect(page.locator("#quick-stock")).to_be_hidden()
        self.view(page, "Verlauf")
        expect(page.locator("#day-entries")).to_contain_text("4 mg")
        self.correct(page, "6")
        latest = json.loads(next(data for key, data in reversed(self.records(page)) if ":intake:" in key))
        self.assertEqual(latest["value"]["stock"]["id"], stock_id)
        self.assertEqual(latest["value"]["stock"]["qty"], "3")

    def test_late_offline_allocation_keeps_original_strength_anchor(self):
        editor = self.open_plugin()
        self.setup_template(editor, unit="mg")
        self.create_stock(editor)
        offline = self.open_plugin(storage_state=editor.context.storage_state())
        self.capture_now(offline, "3")
        self.save_capture(offline)
        original = next(json.loads(data)["value"]["stock"] for key, data in self.records(offline)
                        if ":intake:" in key)
        card = editor.locator("#stock-list > li")
        card.get_by_role("button", name="Bestand bearbeiten").click()
        dialog = editor.locator("#stock-edit-form")
        dialog.locator('[name="strength"]').fill("2")
        dialog.locator('[name="qty"]').fill("40")
        dialog.get_by_role("button", name="Änderung speichern").click()
        expect(card).to_contain_text("40 Stück")
        self.load(editor, self.records(offline))
        expect(card).to_contain_text("Bestand abgleichen")
        self.view(editor, "Verlauf")
        expect(editor.locator("#day-entries")).to_contain_text("3 mg")
        self.correct(editor, "4")
        corrected = next(json.loads(data)["value"]["stock"] for key, data in reversed(self.records(editor))
                         if ":intake:" in key)
        self.assertEqual(corrected["anchor"], original["anchor"])
        self.assertEqual(corrected["qty"], "4")

    def test_multiple_strengths_manual_switch_and_no_implicit_conversion(self):
        page = self.open_plugin()
        self.setup_template(page, unit="mg")
        self.create_stock(page)
        self.create_stock(page, name="Fiktiv andere Stärke", strength="2", qty="10")
        self.capture_now(page, "3")
        panel = page.locator("#quick-stock")
        expect(panel.locator("p")).to_contain_text("Kein automatischer Abzug")
        panel.locator("select").select_option(label="Fiktiv Packung · 1 mg je Stück")
        panel.locator("input").fill("3")
        self.save_capture(page)
        self.view(page, "Verlauf")
        page.locator("#day-entries").get_by_role("button", name="Korrigieren").click()
        editor = page.locator("#edit-stock")
        editor.locator("select").select_option(label="Fiktiv andere Stärke · 2 mg je Stück")
        editor.locator("input").fill("1")
        page.get_by_role("button", name="Änderung speichern").click()
        self.view(page, "Vorlagen")
        cards = page.locator("#stock-list > li")
        expect(cards.filter(has_text="Fiktiv Packung")).to_contain_text("300 Stück")
        expect(cards.filter(has_text="Fiktiv andere Stärke")).to_contain_text("9 Stück")

    def test_android_webview_previews_selected_rows_even_with_allow_downloads(self):
        setup = """
Object.defineProperty(navigator, 'userAgent', {value: 'Mozilla/5.0 (Linux; Android 10; K; wv) AppleWebKit/537.36 Version/4.0 Chrome/140.0.0.0 Mobile Safari/537.36'});
window.exportCalls = [];
URL.createObjectURL = () => { exportCalls.push('blob'); throw new Error('Unexpected byte export'); };
window.print = () => exportCalls.push('print');
navigator.share = () => exportCalls.push('share');
"""
        flags = "allow-scripts allow-same-origin allow-modals allow-downloads"
        page = self.open_plugin(setup=setup, sandbox=flags)
        frame = page.frame(name="plugin")
        records, _ = self.export_fixture()
        self.load(frame, records)
        self.view(frame, "Export")
        frame.get_by_label("Von", exact=True).fill("2025-01-01")
        frame.get_by_label("Bis einschließlich").fill("2025-01-03")
        expect(frame.get_by_role("button", name="Vorschau anzeigen")).to_be_disabled()
        frame.get_by_role("checkbox", name=re.compile("^Äther")).check()
        frame.get_by_role("button", name="Vorschau anzeigen").click()
        report = frame.locator("#export-report")
        expect(report.locator("li")).to_have_count(65)
        expect(report.get_by_role("heading")).to_be_focused()
        expect(report).to_contain_text("01.01.2025 · 08:00 · UTC+00:00")
        expect(report).to_contain_text("Äther Fiktiv Ω Б")
        expect(report).not_to_contain_text("Archiv Ö Fiktiv")
        frame.get_by_role("checkbox", name=re.compile("^Archiv Ö.*Archiviert")).check()
        expect(report).to_be_hidden()
        frame.get_by_role("button", name="Vorschau anzeigen").click()
        expect(report.locator("li")).to_have_count(66)
        expect(report).to_contain_text("03.01.2025 · 09:00")
        expect(report).to_contain_text("302 Prüfeinheit")
        for excluded in ("Ausgeschlossen", "303 Prüfeinheit", "304 Prüfeinheit",
                         "305 Prüfeinheit", "306 Prüfeinheit", "Versionsverlauf"):
            expect(report).not_to_contain_text(excluded)
        expect(frame.locator("#export-desktop-path")).to_contain_text("In dieser Ansicht kannst du keine PDF speichern.")
        expect(frame.locator("#export-desktop-path")).to_contain_text("unterstützten Desktop-App")
        expect(frame.locator("#export-desktop-path")).not_to_contain_text(re.compile("Ubuntu|Nextcloud"))
        for unavailable in ("#export-download", "#export-print"):
            expect(frame.locator(unavailable)).to_be_hidden()
        expect(frame.locator("#export-download")).not_to_have_attribute("href", re.compile(".+"))
        self.assertEqual(frame.evaluate("exportCalls"), [])
        self.assertEqual(frame.evaluate("testHost.writes.length"), 0)
        self.assertTrue(frame.evaluate("document.documentElement.scrollWidth <= innerWidth"))
        frame.evaluate("testHost.extraKeys.push('log:v1:beschädigt')")
        self.load(frame)
        expect(report).to_be_hidden()
        expect(frame.get_by_role("button", name="Vorschau anzeigen")).to_be_disabled()

    def test_host_without_download_or_print_has_only_local_preview(self):
        page = self.open_plugin(sandbox="allow-scripts allow-same-origin")
        frame = page.frame(name="plugin")
        records, _ = self.export_fixture()
        self.load(frame, records)
        self.view(frame, "Export")
        frame.get_by_label("Von", exact=True).fill("2025-01-03")
        frame.get_by_label("Bis einschließlich").fill("2025-01-03")
        frame.get_by_role("checkbox", name=re.compile("^Archiv Ö")).check()
        frame.get_by_role("button", name="Vorschau anzeigen").click()
        expect(frame.locator("#export-report li")).to_have_count(1)
        expect(frame.locator("#export-report")).to_contain_text("302 Prüfeinheit")
        expect(frame.locator("#export-download")).to_be_hidden()
        expect(frame.locator("#export-print")).to_be_hidden()

    def test_older_desktop_host_retains_print_without_iframe_downloads(self):
        page = self.open_plugin(setup="window.print = () => { window.printRequested = true; };",
                                sandbox="allow-scripts allow-same-origin allow-modals")
        frame = page.frame(name="plugin")
        records, _ = self.export_fixture()
        self.load(frame, records)
        self.view(frame, "Export")
        frame.get_by_label("Von", exact=True).fill("2025-01-03")
        frame.get_by_label("Bis einschließlich").fill("2025-01-03")
        frame.get_by_role("checkbox", name=re.compile("^Archiv Ö")).check()
        frame.get_by_role("button", name="PDF erstellen").click()
        frame.get_by_role("button", name="Drucken / als PDF speichern").click()
        self.assertTrue(frame.evaluate("window.printRequested"))
        expect(frame.locator("#print-report")).to_contain_text("302 Prüfeinheit")
        expect(frame.locator("#print-report")).not_to_contain_text("Ausgeschlossen")
        expect(frame.locator("#export-download")).to_be_hidden()


if __name__ == "__main__":
    unittest.main(verbosity=2)
