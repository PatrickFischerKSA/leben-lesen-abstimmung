# Technische Absicherung – 13. Dezember 2026

Die geführte Regie mit «Weiter» ist der normale Ablauf. Die folgenden manuellen Schritte gelten nur für die bewusst geöffnete erweiterte Regie.

## Projekte einzeln für 90 Sekunden freigeben

1. `?admin` öffnen und anmelden.
2. Unter **Aktuelles Werk** genau ein Projekt wählen und **Publikum** sowie **Jury** für die Runde aktivieren.
3. **90 Sekunden starten** anklicken. Erst die bestätigte Runde startet die gemeinsame Abstimmungsfrist. **Auswahl speichern** bereitet nur Einstellungen vor.
4. Der Countdown läuft in der Regie und bei Publikum/Jury. Neuladen, spätes Einsteigen oder ein geschlossener Regie-Tab setzen ihn nicht zurück.
5. Nach 90 Sekunden sperrt der Server neue Stimmen. Möglichst vor 00:15 speichern und die Bestätigung abwarten; eine erst nach Ablauf eingegangene Übertragung kann nicht mehr zählen.
6. **Runde schliessen** kann jederzeit vorzeitig beenden und räumt nach Ablauf die Runde auf. Publikum und Jury werden dabei ausgeschaltet. Bisherige Stimmen bleiben erhalten.
7. Das nächste Werk wählen, die gewünschten Häkchen setzen und eine neue **90-Sekunden-Runde** starten. Während eine Runde läuft, sind Werkwechsel und ein zweiter Start gesperrt.

Jede Runde hat eine eindeutige Kennung und eine serverseitige Endzeit. Alte Stimmenübertragungen und ein verspätetes Schliessen können eine spätere Runde nicht beeinflussen. Derselbe noch unbestätigte Startvorgang verlängert die Frist bei Wiederholung nicht. Ein bewusster neuer Start nach dem Ende eröffnet dagegen eine neue volle 90-Sekunden-Runde für das ausgewählte Werk.


## Verhalten bei Störungen

- Jede Anfrage endet nach spätestens 8 Sekunden pro Versuch. Statusabfragen und Stimmen erhalten höchstens drei Versuche mit zufälligem, zunehmendem Abstand und Beachtung von `Retry-After`. Dauerhafte Fehler (z. B. geschlossen oder ungültiger Zugang) werden nicht wiederholt.
- Eine Stimme gilt erst nach einer gültigen Serverbestätigung mit dem Nachweis der unabhängigen Zweitsicherung als gespeichert. Während der Übertragung sind Bewertung und Navigation gesperrt. Wiederholte Jurystimmen derselben Sitzung erhöhen die Summe nicht nochmals.
- Ausgewählte Punkte werden als Entwurf im Sitzungsspeicher gesichert und beim erneuten Öffnen desselben Werks wiederhergestellt. Bestätigte Entwürfe werden gelöscht. Gesperrter Browserspeicher führt nicht zum Absturz; dann ist die Sicherung nur im Arbeitsspeicher möglich.
- Nach einem erfolgreichen Erstbesuch kann der Service Worker die öffentliche Oberfläche auch bei einem Netzausfall öffnen. Zuletzt bekannte Teamnamen stehen lokal bereit. API-Antworten, Anmeldedaten und Ergebnisse werden nicht vom Service Worker zwischengespeichert. Bei unterbrochener Verbindung bleibt der Status ausdrücklich unbekannt. Ein Offline-Entwurf ist keine abgegebene Stimme.
- Die Regie behält bei Serverfehlern Anmeldung und letzte Ergebnisse. Nur ein abgewiesener Zugang beendet die Anmeldung. Noch nicht gespeicherte Regieeinstellungen werden durch automatische Abfragen nicht überschrieben.
- Hintergrundtabs pausieren ihre automatische Aktualisierung. Sichtbare Tabs fragen nur benötigte Daten ab, mit zufälligem Abstand und ohne überlappende Polling-Zyklen.

## Backend

Die Stimmenprüfung und das Speichern beachten den geöffneten Status innerhalb derselben SQL-Schreiboperation. Juryquittung und Summenänderung erfolgen in einer Transaktion. Bei einer Störung wird die gesamte Transaktion zurückgerollt; ein Fehler wird nicht als erfolgreiche Bewertung oder angebliche Doppelstimme ausgegeben. Bereits vorhandene Juryquittungen erlauben eine Bestätigung nach verlorener Antwort, auch nach Abstimmungsende.

Ungültige Jury-Authentifizierung wird nicht zur Publikumsstimme herabgestuft. JSON-Anfragen sind auf 8 KiB begrenzt. Werte müssen echte ganze Zahlen von 1 bis 5 sein. Fehlerantworten enthalten CORS-Header und einen wiederholbaren 503-Status bei vorübergehenden Backendfehlern. Fehlende Signaturkonfiguration sperrt das Abstimmungs-API.

Öffentliche Statusabfragen berechnen während der Buchrunden keine Stimmenstatistiken und schreiben nach der Initialisierung keine Daten. Die private Regie kann noch ausstehende Zweitsicherungen erneut schreiben. Schema-Initialisierungen werden pro Datenbankbindung zusammengefasst. Öffnen, Schliessen und Podiumsfreigabe aktualisieren die Einstellungen atomar; ein erneutes Öffnen verbirgt das Podium.

## Wiederholbare Tests

Frontend: `node --test tests/resilience.test.cjs`

Backend (im separaten Sites-Quellcode): `npm run test:voting`

Geprüft werden u. a. 5’000 Stimmenübertragungen mit 250 gleichzeitig gestarteten Anfragen im SQL-Handler-Test sowie 2’500 Übertragungen mit 250 gleichzeitig gestarteten Anfragen in Cloudflare workerd mit lokaler D1. Beide Szenarien verwenden wiederholt dieselben 250 Gerätekennungen; erwartet sind exakt 250 Stimmen und der bekannte Mittelwert. Hinzu kommen 100 parallele Duplikate einer Jurystimme, Transaktionsabbruch zwischen Quittung und Summenänderung, verlorene Bestätigung, Schliessen während einer Übertragung, ungültige Zugänge und Nutzdaten, Timeouts, Offline-Betrieb und blockierter Browserspeicher.

Diese isolierten Tests belegen die geprüfte Logik. Sie sind kein Nachweis für eine bestimmte globale Cloudkapazität oder die WLAN-Kapazität am Veranstaltungsort. Es werden keine Teststimmen in die Produktionsdatenbank eingetragen.

## Durchführung am Anlass

1. Auf dem Regiegerät und dem Präsentationsgerät die Seite vorher mit Internet öffnen. Für die Regie eine zweite Internetverbindung bereithalten.
2. Bei einer Störung die Seite und Jurysitzung offen lassen. «Gespeichert» abwarten; bei fehlender Bestätigung mit derselben Sitzung erneut speichern. Keine neue Jurysitzung eröffnen, um eine unklare Übertragung zu wiederholen.
3. Vor dem Finale Publikum und Jury schliessen, die erfolgreiche Statusaktualisierung abwarten und Ergebnisse aktualisieren. CSV und Präsentation lokal exportieren. Die Präsentation lässt sich unabhängig vom Server zeigen.
4. Bei längerem vollständigem Netzausfall den Abstimmungszeitraum organisatorisch verlängern und erst nach Wiederherstellung der Verbindung abschliessen. Für einen Totalausfall Papierwertungen bereithalten; diese werden nicht automatisch importiert.

Die Publikumskennung ist an den Browserspeicher gebunden. Mehrere Browser oder gelöschter Speicher können zusätzliche Kennungen erzeugen. Die Jury wird pro anonymer Anmeldung erkannt, nicht pro natürlicher Person. Eine manipulationssichere Personenwahl würde persönliche Einmalzugänge und ein anderes Identitätskonzept erfordern.

Beim nächsten Softwareupdate sowohl den App-Versionsparameter in `index.html` und `sw.js` als auch den Cache-Namen in `sw.js` aktualisieren. Aktive Tabs wechseln ihre Service-Worker-Version erst nach ihrem Schliessen; dadurch wird eine laufende Wertung nicht durch ein Update ersetzt.

Der Backend-Sicherheitsstand wurde ebenfalls aktualisiert. Nach der Installation meldet `npm audit` keine bekannten Sicherheitslücken. Die bestehende Projektplattform startet mit dem aktualisierten Build; ihre vier Hauptseiten liefern erfolgreiche Antworten.

## Live-Prüfung nach der Backend-Veröffentlichung

Backend-Version 34 (Quellcode `f78262f57eb087796ed5d90c937c451e7c1652ec`) wurde erfolgreich veröffentlicht. Anschliessend bestanden am 12. Dezember 2026 um 16:06 Uhr (Zürich) 100 Statusabfragen mit maximal zehn gleichzeitig laufenden Anfragen: 100 × HTTP 200, korrekte Statusstruktur sowie Cache- und CORS-Header. Gemessene Antwortzeit: Median 219 ms, 95. Perzentil 734 ms, Maximum 925 ms. Das öffentliche Podiums-API antwortete ebenfalls mit HTTP 200. Diese begrenzte Live-Probe enthielt keinerlei Stimmen- oder Einstellungsschreibvorgänge und ist kein Kapazitätsversprechen.

## Dauerhaft sichtbarer Wiedereinstieg

Der QR-Code ist auf grossen Bildschirmen in einer festen Seitenleiste sichtbar, auf Handys in einer festen unteren Leiste. Er bleibt beim Scrollen und beim Wechsel zwischen Abstimmung, Jury, Regie und Podium sichtbar. Vollbild wird für die gesamte Seite geöffnet, damit der QR-Code erhalten bleibt. «QR-Code gross anzeigen» öffnet eine grosse Scanansicht; «Zur Abstimmung» führt ohne Neuladen zum aktuellen Bewertungszugang zurück. Der QR-Code wurde lokal dekodiert und verweist direkt auf https://patrickfischerksa.github.io/leben-lesen-abstimmung/ . Es gibt keine Weiterleitung über einen externen QR-Dienst.

Der eingebettete Prüfbrowser hat die HTML-Vollbildanforderung abgewiesen; deshalb konnte der tatsächliche Vollbildbetrieb hier nicht bestätigt werden. Scrollen, Desktop-/Handylayout, Grossansicht und Ansichtswechsel wurden im Browser geprüft. Der Vollbildpfad richtet sich in unterstützenden Browsern auf das gesamte Dokument statt nur auf das Podium, damit die QR-Leiste zum Vollbildinhalt gehört.

## Timer-Prüfung

Die Prüfungen umfassen einen realen 90-Sekunden-Durchlauf in workerd mit isolierter D1, ohne Regie-Callbacks während der Laufzeit. Nach Ablauf sind neue Stimmen gesperrt; bereits gespeicherte Juryquittungen bleiben bestätigbar. Zusätzlich geprüft: manuelles Schliessen, doppelte Starts ohne Verlängerung, fremde oder alte Rundenkennungen, veraltete Schliessanfragen, Neuladen im Browser, sofortige Rücksetzung der Regie auf Pause sowie Countdown und QR-Code auf schmalen Displays. Produktionsdaten wurden nicht für Testabstimmungen verwendet.


## Laufende Sicherung jeder bestätigten Stimme

Jede neue Abgabe wird atomar in D1 angewendet und zusätzlich als unveränderlicher, verschlüsselter Beleg im getrennten R2-Speicher abgelegt. Erst danach liefert das API `durablyBackedUp:true`; die Oberfläche verlangt diesen Nachweis. Fehlt er, erscheint keine erfolgreiche Speicherbestätigung. Derselbe unklare Versuch behält seine UUID für einen sicheren Wiederholungsversuch. Noch nicht unabhängig gesicherte Abgaben sperren Schliessen, Weiter und Siegerfreigabe.

Lokale CSV und PDF nach jeder Buchrunde bleiben zusätzlich bestehen. Unter «Notfall: Sicherung wiederherstellen» kann die Regie «Aktuellste laufende Zweitsicherung prüfen» wählen. Beim Import einer älteren Originaldatei ergänzt der Server automatisch neuere laufende Abgaben aus dem unabhängigen Archiv. Nach geprüftem Import bleiben Timer und Siegeranzeige geschlossen. Bereits bestätigte Abgaben bleiben enthalten; in einer Nachrunde fehlen nur die unbestätigten Abgaben. Wiederholte Importe oder Belege zählen nicht doppelt. Ein älteres Backup darf neuere bestätigte Stimmen nicht verwerfen.

Der R2-Beleg enthält pseudonyme Kennungen und verschlüsselte Bewertungen, ohne Namen, E-Mail, Passwörter oder Sitzungstoken. Die lokalen CSV/PDF exportieren weiterhin nur Jury-Summen und Empfangsbelege. Die vorhandenen Systemschlüssel müssen für Wiederherstellung und Entschlüsselung erhalten bleiben.

Der zusätzliche vollständige Absturztest ist im Backend mit `node tests/crash-full-event-durable.mjs` reproduzierbar: zehn echte 90-Sekunden-Runden, SIGKILL mitten in Buch 06, Löschen der ganzen Test-D1, Import der PDF nach Buch 05 und Ergänzung der 200 Publikums- und sechs Juryabgaben aus der laufenden Runde. Der getrennte R2-Speicher bleibt erhalten. Ein gleichzeitiger Verlust beider Speicher und aller lokalen Kopien ist damit nicht abgedeckt. Ausschliesslich isolierte synthetische Testdaten.


## Verbindliche lokale Sicherung während der laufenden Runde

Eine bestätigte Stimme liegt zusätzlich in einer echten Datei auf dem Regiecomputer. Die private Regie holt etwa jede Sekunde den neuesten vollständigen Stand, schreibt bei Änderungen eine neue signierte JSON-Datei, schliesst sie, liest sie zurück und vergleicht SHA-256. Erst danach erhält der Server einen signierten, an Dateiprüfsumme, Standnummer und Regiefenster gebundenen Sicherungsbeleg. Das Stimmen-API und die Oberfläche verlangen `locallyBackedUp:true`; Datenbank und R2 allein erzeugen keine erfolgreiche Speicherbestätigung mehr.

Vor dem Anlass in Chrome oder Edge einmal einen lokalen Ordner auf der Festplatte freigeben. Auf «Lokal gesichert und zurückgelesen» warten. Regie während des Anlasses sichtbar geöffnet lassen, Computer nicht schlafen lassen. Ein Browserdownload genügt für diesen Nachweis nicht. Unveränderte Dateien werden erneut geprüft, ohne laufend weitere Dateien zu erzeugen. Die Sicherungsfreigabe verfällt nach zehn Sekunden ohne bestätigtes Lebenszeichen. Fehlende Freigabe, volle Festplatte, beschädigte Datei oder eine geschlossene Regie führen zu einer klar gemeldeten Unterbrechung ohne falsche Bestätigung.

Nach Verlust beider Serverspeicher die lokale `LEBEN-LESEN_LAUFEND_… .json` mit der höchsten Standnummer über «Notfall: Sicherung wiederherstellen» importieren. CSV/PDF nach den Büchern bleiben ergänzend bestehen, die laufende JSON enthält zusätzlich die inzwischen bestätigten Abgaben. Lokale Dateien privat aufbewahren; sie enthalten keine Namen, E-Mail-Adressen, Passwörter oder einzelnen Jurywerte. Der ursprüngliche Systemschlüssel bleibt Voraussetzung. Ein vorhandener neuerer Datenbankstand wird durch eine ältere lokale Datei nicht überschrieben.
