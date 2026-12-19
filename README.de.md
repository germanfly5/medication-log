# Medication Log

[English](README.md) · Deutsch

Medication Log ist ein Plugin für Super Productivity ab 19.3.0. Es erfasst
Medikamenteneinnahmen und führt auf Wunsch Tablettenbestände. Es zeigt die
erfassten Daten und gibt keine Einnahme- oder Dosierungsempfehlungen.

## Installation und Update

1. Lade `medication-log-1.4.0.zip` aus den Release-Dateien herunter oder
   verwende das bytegleiche lokal gebaute ZIP. Entpacke es nicht.
2. Installiere es auf jedem Gerät unter **Einstellungen → Plugins**. In
   neueren Hosts wählst du **Community → Aus Datei installieren**. Aktiviere
   **Medication Log** und öffne es über das App-Menü.
3. Für ein Update zuerst synchronisieren und über das vorhandene Plugin
   installieren. Die ID bleibt `einnahmeprotokoll`. Vorlagen, Einträge und
   Verlauf bleiben ohne Migration erhalten. Erneut synchronisieren und im
   Plugin **Neu laden** wählen.

Alle synchronisierenden Geräte, auch gerade offline genutzte, brauchen vor
Löschen oder Rückgängig mindestens Plugin-Version 1.1.0 und vor der ersten
Bestandsanlage mindestens 1.3.0. Ältere Clients können das Schreiben sperren,
sobald sie unbekannte Datensätze empfangen. Hat ein Altgerät nach Aktivierung
des Bestands offline gebucht, aktualisiere es, synchronisiere und zähle den
betroffenen Bestand physisch nach.

## Sprache und Erfassung

**Englisch** ist der Standard. Wähle oben im Plugin **English** oder
**Deutsch**. Die Wahl bleibt im lokalen App- oder Browserprofil außerhalb des
Syncs. Die Plugin-Liste zeigt englische Metadaten. Eingegebene Namen und
Einheiten bleiben erhalten. Mengen akzeptieren Dezimalpunkt oder Komma.

Du kannst Vorlagen anlegen oder archivieren, Einnahmen erfassen und
korrigieren und die letzte geklärte Einnahme zur gewählten Vorlage sehen.
Die Menge bleibt dabei leer. Der Verlauf enthält Tagesliste und Kalender.
Vergleiche stellen Woche oder Monat der Vorperiode gegenüber. Laufende
Zeiträume vergleichen nach Möglichkeit gleich viele verstrichene Tage. Die
Woche beginnt montags. Summen bleiben je Vorlage und Einheit getrennt.
Offene Korrekturkonflikte erscheinen mit ihrem Versionsverlauf.

## Optionaler Tablettenbestand

Unter **Vorlagen → Tablettenbestand verwalten** kannst du je Stärke einen
benannten Bestand und auf Wunsch eine Niedrigbestand-Schwelle anlegen.
Alte Einträge werden nicht nachträglich abgezogen. Kontrolliere vor dem
Speichern den vorgeschlagenen Abzug. Der automatische Abzug erfordert einen
einzigen Bestand zur Vorlage, dieselbe Einheit und eine exakte ganze
Stückzahl. Du kannst den Bestand und ganze Stücke auch ausdrücklich wählen
oder ohne Abzug erfassen.

Auffüllen addiert Stücke. Nachzählen legt einen neuen physischen Stand fest.
Korrektur, Löschung und Rückgängig passen die Abzüge zu dieser Zählung an.
Ist der Saldo nach dem Sync unklar, löse offene Einnahmekonflikte, gleiche alle
Geräte ab und zähle nach. Ein negativer Rechenstand wird angezeigt und
blockiert die Erfassung nicht.

## Sync, Datenschutz und PDF

Das Plugin speichert über Super Productivity und nutzt den dort eingerichteten
Sync, etwa verschlüsselten Nextcloud-Sync, wenn er im Host aktiviert ist.
Ein lokal sichtbarer Eintrag bestätigt keinen Abgleich auf einem anderen Gerät.
Das Plugin hat kein Backend und keine Telemetrie. Der Datenschutz hängt auch
von Host-Einstellungen und Gerätezugriff ab. Gelöschte Versionen können im
Verlauf und in Sicherungen erhalten bleiben.

Wähle im **Export** Vorlagen und einen Zeitraum einschließlich beider Grenztage.
Android zeigt eine lokale gefilterte Vorschau. Für eine PDF auf den Desktop
synchronisieren, neu laden und dieselbe Auswahl treffen. Wähle auf einem
Desktop-Host mit Iframe-Download **PDF erstellen → PDF speichern**.
Bei einem älteren Desktop-Host mit Druckdialog steht **Drucken / als PDF
speichern** bereit. Die PDF ist eine lokale unverschlüsselte Datei außerhalb
des Plugin-Syncs.

## Bauen und testen

Der Build benötigt Node.js 20+ und Python 3.9+. Tests benötigen Python 3.10+,
Playwright 1.62.0, Chromium und Poppler (`pdftotext`, `pdfinfo`).

```sh
npm ci --ignore-scripts
python3 scripts/build.py --source
node --test tests/model.test.mjs
CHROMIUM_PATH=/usr/bin/chromium python3 tests/test_plugin.py
```

In `dist/` entsteht `medication-log-1.4.0.zip` und bei `--source` zusätzlich
`medication-log-1.4.0-source.zip`. Tests verwenden fiktive Daten und simulierte
Speicher. Die Build-Abhängigkeiten stehen in den
[Lizenzhinweisen der Drittanbieter](THIRD_PARTY_NOTICES.md).
