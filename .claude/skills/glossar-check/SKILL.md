---
name: glossar-check
description: Prüft Texte und Übersetzungen auf einheitliche Fachbegriffe, unerlaubte Versprechen und nicht freigegebenes Bangla, mit Glossar und Agenten-Schwarm. Nutzen bei „Glossar“, „Begriffe prüfen“, „Textqualität“, „DeepL-Glossar“, „Übersetzung prüfen“ oder bevor neue Seitentexte live gehen.
---

# Glossar-Check

Ein Glossar legt fest, welches Wort wir benutzen und welches nicht. Dieser Skill prüft Texte dagegen und baut daraus eine Datei für DeepL.

`SKILL_ORDNER` ist der Ordner, in dem diese Datei liegt.

## Dateien
- `glossar.csv`: das Glossar **dieses** Repos. Begriffe anderer Projekte oder Marken gehören nicht hinein.
- `scripts/glossar.py`: Prüfprogramm. Braucht nur Python 3, ändert keine Texte.

Spalten: `de,en,bn,bn_freigabe,vermeiden,notiz`
- `vermeiden`: falsche Schreibweisen, getrennt mit `|`
- `bn`: nur Text, den ein Mensch mit Muttersprache Bangla geliefert hat. `bn_freigabe` ist erst nach seiner Zusage `ja`.

## Ablauf
1. **Glossar ansehen.** Ist es leer, 10 bis 30 wichtige Begriffe aus den Texten des Repos vorschlagen und André zeigen. Erst nach seinem Ja eintragen.
2. **Programm laufen lassen:**
   `python3 SKILL_ORDNER/scripts/glossar.py pruefen`
   `python3 SKILL_ORDNER/scripts/glossar.py texte DATEI [DATEI ...]`
   Anderes Glossar: `--glossar PFAD.csv` direkt hinter `glossar.py` setzen.
   Geeignet sind .html, .md und .txt. „HINWEIS Versprechen?“ immer selbst lesen: „Wir versprechen kein Visum“ ist erlaubt, „Visum garantiert“ nicht. Null Meldungen heißt nicht, dass alle Aussagen stimmen. Dafür gibt es Schritt 3.
3. **Schwarm nach Umfang starten.** Bis etwa 3 kurze Seiten prüft Claude selbst. Bei mehr Text starten höchstens 3 Agenten gleichzeitig. Alle lesen nur, keiner ändert etwas:
   - **Begriffe:** gleiche Sache, gleiches Wort? Stimmt das Englisch mit der amtlichen Bezeichnung überein? Welche Begriffe fehlen im Glossar?
   - **Fakten:** jede prüfbare Aussage mit einer offiziellen Quelle abgleichen (Behörde, Botschaft, Anbieter). Ohne Quelle gilt sie als „nicht belegt“, nicht als falsch.
   - **Verständlichkeit und Regeln:** kurze Sätze, Rechtschreibung, keine Versprechen zu Visum, Erfolg oder Heilung, keine Daten echter Kunden.
   Jeder Agent meldet: Datei, genaue Textstelle, Problem, Vorschlag, Quelle.
4. **Gegenprüfen.** Claude schlägt jede Meldung selbst am Text nach, streicht Doppeltes und Geschmacksfragen.
5. **Ergebnis zeigen:** eine Liste „muss geändert werden“ und eine „kann“. Texte erst nach Andrés Ja ändern.

Fehlt das Agent-Werkzeug, die drei Rollen nacheinander selbst durchgehen.

## Datei für DeepL
`python3 SKILL_ORDNER/scripts/glossar.py deepl ZIELDATEI.csv`

Schreibt die Wortpaare Deutsch–Englisch, UTF-8, mit Komma getrennt. Zeilen ohne Englisch bleiben weg. Vor dem Hochladen in der DeepL-Hilfe nachsehen, was der eigene Tarif erlaubt.
Bangla geht nicht in diese Datei: Laut DeepL-Entwicklerdoku (Stand Dezember 2026) gibt es für Bangla keine Glossare.

## Feste Regeln
- Claude schreibt und übersetzt kein Bangla.
- Keine Schlüssel, Passwörter oder Kundendaten ins Glossar. Viele Repos sind öffentlich.
- Änderungen auf einem eigenen Zweig mit Entwurf-PR. Übernehmen erst, wenn André „merge“ sagt.
