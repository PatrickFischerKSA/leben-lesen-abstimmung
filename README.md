# LEBEN LESEN – Abstimmung

Statische GitHub-Pages-Oberfläche für die Publikums- und Juryabstimmung des FMS-Kreativprojekts **LEBEN LESEN**.

- Öffentliche Abstimmung: `index.html`
- Juryzugang: `?jury`
- Abstimmungsregie: `?admin`
- Datenhaltung: Cloudflare Worker + D1 und verschlüsselter R2-Zweitspeicher des eigenständigen Abstimmungsdienstes

Die Seite speichert keine Passwörter und keine Ergebnisse im GitHub-Repository. Gerätekennungen werden im Browser erzeugt und vom Backend nur als HMAC-Hash gespeichert. E-Mail-Adressen der Jury werden nicht persistiert und nicht in Sitzungstokens übernommen; jede Juryanmeldung erhält stattdessen ein zufälliges, nicht zuordenbares Sitzungspseudonym. Jurywerte werden beim Absenden atomar zu Summen addiert. Zur Wiederherstellung auch laufender Runden liegt zusätzlich ein verschlüsselter Einzelbeleg ohne Namen, E-Mail oder Sitzungstoken in einem unabhängigen R2-Speicher. Dashboard sowie lokale CSV/PDF enthalten ausschliesslich die aggregierten Jurywerte und pseudonyme Empfangsbelege.

Technische Absicherung, wiederholbare Störungstests und Hinweise für den Anlass: [RESILIENZ.md](RESILIENZ.md).

Jede neue Speicherbestätigung setzt Datenbank, unabhängigen Zweitspeicher und eine geschriebene und zurückgelesene lokale Datei auf dem Regiecomputer voraus. Bei unklarer Antwort bleibt derselbe Speicherbeleg für einen sicheren Wiederholungsversuch erhalten. Die Regie kann unter «Notfall: Sicherung wiederherstellen» die aktuellste laufende Zweitsicherung prüfen. Beim Dateiimport werden neuere laufende Abgaben automatisch ergänzt. Lokale CSV und PDF nach jedem Buch bleiben zusätzlich erhalten.


Die Regie benötigt Chrome oder Edge, einen einmal freigegebenen lokalen Sicherungsordner und ein während des Anlasses sichtbar geöffnetes Regiefenster. Ohne frischen lokalen Sicherungsbeleg startet keine neue Runde und wird keine neue Abgabe bestätigt. Bei Verlust beider Serverspeicher kann die lokale Datei `LEBEN-LESEN_LAUFEND_<Standnummer>_<UUID>.json` mit der höchsten Standnummer importiert werden. Die Serverdienste und der ursprüngliche Systemschlüssel müssen vor der Wiederaufnahme verfügbar sein.

Seit 13.12.2026 verwenden beide GitHub-Oberflächen direkt den eigenständigen Dienst unter https://leben-lesen-abstimmung-unabhaengig.patrickoliverfischer.chatgpt.site/api mit eigener Datenbank und eigenem R2-Speicher. Er benötigt das FMS-Hauptprojekt nicht. Bei der Umstellung waren dort null Stimmen vorhanden. Regie und Jury melden sich vor dem Anlass einmal neu an; danach bestehende Jury-Tabs beibehalten. Die private lokale Schlüsselsicherung gehört zum aktualisierten Notfallpaket. Beide Hostingprojekte liegen weiterhin beim gleichen Anbieter.
