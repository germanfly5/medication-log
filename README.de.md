# Medication Log

[English](README.md) · Deutsch

Halte Medikamenteneinnahmen und auf Wunsch deinen Tablettenbestand direkt in Super Productivity fest (ab Version 20.0.0).

## Was das Plugin kann

- Einnahmen per Vorlage erfassen, den letzten Eintrag sehen und Einträge ändern, löschen oder rückgängig machen.
- Lieblingsvorlagen für die Schnellerfassung anheften und sortieren, separat pro App-Profil.
- Im Kalender nachschauen, Einnahmen für einen gewählten Tag nachtragen und Notizen im Verlauf bearbeiten.
- Zwischen detaillierter und kompakter Verlaufsansicht wechseln; kompakt zeigt Medikament, Dosis, Uhrzeit und geschätztes Wirkfenster.
- Optional Einnahmepläne mit individuellen Uhrzeiten und Mengen, Wochentagen und Start-/Enddatum anlegen. Termine erfassen, auslassen oder offen lassen; Pläne bearbeiten und rückdatieren, ohne tatsächliche Einnahmen zu verändern.
- Wochen- oder Monatssummen vergleichen.
- Im Verlauf ein selbst geschätztes Wirkfenster anzeigen, aus der Vorlage übernommen oder pro Eintrag eingestellt. Es gibt nicht an, wann du die nächste Dosis nehmen kannst.
- Tabletten nach Stärke verwalten. Bestände bearbeiten, entfernen, auffüllen oder nachzählen und Hinweise bei niedrigem Bestand einstellen.
- Nach Medikament und Zeitraum filtern: Vorschau auf Android, PDF auf unterstützten Desktop-Apps.
- Im Plugin zwischen Englisch (Standard) und Deutsch wechseln.

## Installation

1. Lade `medication-log-<version>.zip` aus dem [neuesten Release](../../releases/latest) herunter, nicht das Quellarchiv.
2. Öffne auf jedem Gerät **Einstellungen → Plugins**, installiere die ZIP ohne Entpacken und aktiviere Medication Log.

Beim Update zuerst synchronisieren und eine Sicherung erstellen. Installiere v1.8.0 auf allen synchronisierten Geräten, bevor du Einnahmepläne nutzt. Ältere Versionen können die neuen Plandaten nicht lesen.

## Screenshots

Beide Ansichten zeigen fiktive Testdaten.

<img src="docs/images/quick-entry-demo.png" alt="Schnelleingabe mit letzter Einnahme und Bestandsabzug" width="500">

<img src="docs/images/calendar-demo.png" alt="Kalender und Tagesprotokoll mit Beispieleinträgen" width="500">

## Datenschutz

Das Plugin nutzt die Sync-Einstellungen von Super Productivity; die Verschlüsselung beim Sync hängt von deiner Konfiguration ab. Es hat keinen eigenen Server und keine Telemetrie. Einnahmenotizen und geschätzte Wirkfenster werden mit deinen übrigen Plugin-Daten synchronisiert, aber nicht exportiert. PDFs sind lokale, unverschlüsselte Dateien. Gelöschte Einträge und Notizen können in früheren Versionen der Einträge oder in Sicherungen bleiben. Nur bestätigte tatsächliche Einnahmen zählen für Bestand, Summen und Export. Das Plugin protokolliert und gibt keine Dosierungsempfehlungen.

Das ursprüngliche Plugin wurde von [germanfly5](https://github.com/germanfly5) entwickelt. Lizenz: [Apache 2.0](LICENSE). Siehe auch [NOTICE](NOTICE) und [Drittlizenzen](THIRD_PARTY_NOTICES.md).

[Mitwirken](CONTRIBUTING.md) · [Sicherheitsmeldungen](SECURITY.md)
