#!/usr/bin/env python3
"""Glossar-Check: prüft glossar.csv und Texte, baut die DeepL-Datei. Nur Python-Standard."""
import argparse
import csv
import html
import re
import sys
import unicodedata
from pathlib import Path

SPALTEN = ["de", "en", "bn", "bn_freigabe", "vermeiden", "notiz"]
STANDARD = Path(__file__).resolve().parent.parent / "glossar.csv"
BANGLA = re.compile(r"[\u0980-\u09FF](?:[\u0980-\u09FF\u200c\u200d\u0964,–-]|[ \t\u00a0])*")
ADRESSE = re.compile(r"https?://\S+|www\.\S+|\S+@\S+\.\w+")
MAX_BYTES = 1024  # Grenze je Eintrag in der DeepL-API
ENDUNG = r"(?:e|en|er|es|em|s|n)?"

# Versprechen: Wort der Sicherheit und Wort des Erfolgs im selben Satz
SICHER = re.compile(r"garant\w*|100\s*%|hundertprozent\w*|\bversprech\w*|\bsicher(?:e[nrs]?)?\b|\w+garantie\w*", re.I)
ERFOLG = re.compile(r"vis(?:um|a)\w*|prüfung\w*|besteh(?:st|en|t)\b|erfolg\w*|heil(?:t|en|ung)\b|gewinn\w*", re.I)


class Abbruch(Exception):
    pass


def lies(pfad):
    try:
        return unicodedata.normalize("NFC", Path(pfad).read_text(encoding="utf-8-sig"))
    except UnicodeDecodeError:
        raise Abbruch(f"{pfad}: nicht als UTF-8 gespeichert. Bitte neu als UTF-8 speichern.")
    except OSError as e:
        raise Abbruch(f"{pfad}: nicht lesbar ({e.strerror})")


def laden(pfad):
    roh = lies(pfad)
    if roh.split("\n", 1)[0].count(";") >= 5:
        raise Abbruch(f"{pfad}: mit Semikolon getrennt. Bitte mit Komma getrennt speichern.")
    leser, zeilen, start = csv.DictReader(roh.splitlines(keepends=True), strict=True), [], 2
    try:
        if leser.fieldnames != SPALTEN:
            raise Abbruch(f"{pfad}: Kopfzeile muss lauten: {','.join(SPALTEN)}")
        for z in leser:
            nr, start = start, leser.line_num + 1
            if None in z or None in z.values():
                raise Abbruch(f"{pfad}, Zeile {nr}: falsche Anzahl Spalten (Text mit Komma in \"...\" setzen)")
            if any(v.strip() for v in z.values()):
                zeilen.append({k: v.strip() for k, v in z.items()} | {"nr": nr})
    except csv.Error as e:
        raise Abbruch(f"{pfad}: CSV beschädigt, vermutlich fehlt ein Anführungszeichen ({e})")
    return zeilen


def varianten(z):
    return [v.strip() for v in z["vermeiden"].split("|") if v.strip()]


def muster(wort, endung=ENDUNG):
    return re.compile(r"(?<!\w)" + r"\s+".join(map(re.escape, wort.split())) + endung + r"(?!\w)", re.I)


def glossar_fehler(zeilen):
    fehler, gesehen = [], {}
    for z in zeilen:
        nr, de = z["nr"], z["de"]
        if not de:
            fehler.append(f"Zeile {nr}: Spalte de ist leer")
        elif de.casefold() in gesehen:
            fehler.append(f"Zeile {nr}: „{de}“ steht schon in Zeile {gesehen[de.casefold()]}")
        gesehen.setdefault(de.casefold(), nr)
        for k in ("de", "en"):
            if len(z[k].encode()) > MAX_BYTES:
                fehler.append(f"Zeile {nr}: {k} ist zu lang für DeepL")
        if z["bn_freigabe"] not in ("", "ja"):
            fehler.append(f"Zeile {nr}: bn_freigabe darf nur „ja“ oder leer sein")
        if z["bn_freigabe"] == "ja" and not z["bn"]:
            fehler.append(f"Zeile {nr}: Freigabe ohne Bangla-Text")
        if re.search("[,;]", z["vermeiden"]):
            fehler.append(f"Zeile {nr}: in „vermeiden“ mit | trennen, nicht mit Komma oder Semikolon")
    for z in zeilen:
        for v in varianten(z):
            # Nur andere Gross-/Kleinschreibung desselben Begriffs geht nicht: das Programm achtet nicht darauf
            if v.casefold() in gesehen:
                fehler.append(f"Zeile {z['nr']}: „{v}“ soll vermieden werden, ist aber in Zeile {gesehen[v.casefold()]} der richtige Begriff")
    return fehler


def attribute(m):
    """Sichtbare oder von Google gelesene Texte aus einem HTML-Tag, Zeilenumbrüche bleiben."""
    tag, aus, pos = m.group(0), [], 0
    for a in re.finditer(r"\b(?:alt|title|placeholder|content|aria-label)\s*=\s*(\"[^\"]*\"|'[^']*')", tag, re.I):
        aus += ["\n" * tag.count("\n", pos, a.start(1)), " ¦ ", a.group(1)[1:-1]]
        pos = a.end(1)
    return "".join(aus) + "\n" * tag.count("\n", pos) + " ¦ "


def lesbar(pfad):
    """Text mit unveränderten Zeilennummern, ohne HTML-Technik."""
    s = lies(pfad)
    if Path(pfad).suffix.lower() in (".html", ".htm"):
        leer = lambda m: "\n" * m.group(0).count("\n")
        tag = r"(?:[^>\"']|\"[^\"]*\"|'[^']*')*>"
        s = re.sub(r"<!--.*?-->", leer, s, flags=re.S)
        s = re.sub(r"<(script|style)\b.*?</\1\s*>", leer, s, flags=re.S | re.I)
        s = re.sub(r"<br\b" + tag, lambda m: " " + leer(m), s, flags=re.I)
        s = re.sub(r"</?(?:b|i|em|strong|span|a|u|small|mark|font|wbr|sup|sub|code)\b(?![^>]*\b(?:title|aria-label)=)" + tag, leer, s, flags=re.I)
        s = re.sub(r"</?[a-zA-Z!]" + tag, attribute, s)
        s = re.sub(r"&#(?:10|13|x0*[ad]);", " ", s, flags=re.I)
        s = "\n".join(html.unescape(x).replace("\n", " ") for x in s.split("\n"))
    elif Path(pfad).suffix.lower() == ".md":
        s = re.sub(r"\*{1,3}", "", s)
    s = re.sub("[\u00ad\u200b\ufeff]", "", s)
    return ADRESSE.sub(" ¦ ", s)


def norm(s):
    return " ".join(s.split()).strip(" \u0964,–-")


def text_meldungen(pfad, zeilen):
    s, funde, hinweise = lesbar(pfad), [], []
    zeile = lambda pos: s.count("\n", 0, pos) + 1
    erlaubt = [m.span() for z in zeilen if z["de"] for m in muster(z["de"]).finditer(s)]
    treffer = [(m.start(), m.end(), z["de"]) for z in zeilen for v in varianten(z) for m in muster(v).finditer(s)]
    treffer.sort(key=lambda t: (t[0], -t[1]))
    ende = -1
    for a, b, de in treffer:
        if b <= ende or any(x <= a and b <= y for x, y in erlaubt):
            continue
        ende = b
        funde.append((zeile(a), f"„{norm(s[a:b])}“ vermeiden, besser: „{de}“"))
    frei = [norm(z["bn"]) for z in zeilen if z["bn_freigabe"] == "ja"]
    for m in BANGLA.finditer(s):
        stueck = norm(m.group(0))
        if stueck and stueck not in frei:
            funde.append((zeile(m.start()), f"Bangla ohne Freigabe: {stueck[:60]}"))
    for m in re.finditer(r"[^.!?¦\n]+", s):
        satz = m.group(0)
        if SICHER.search(satz) and ERFOLG.search(satz):
            hinweise.append((zeile(m.start()), f"Versprechen? Bitte lesen: „{norm(satz)[:100]}“"))
    return sorted(set(funde)), sorted(set(hinweise))


def texte(dateien, zeilen):
    summe = offen = defekt = 0
    for datei in dateien:
        try:
            funde, hinweise = text_meldungen(datei, zeilen)
        except Abbruch as e:
            print("FEHLER", e)
            defekt += 1
            continue
        for nr, text in funde:
            print(f"{datei}:{nr}: {text}")
        for nr, text in hinweise:
            print(f"{datei}:{nr}: HINWEIS {text}")
        summe += len(funde)
        offen += len(hinweise)
    print(f"{len(dateien) - defekt} Dateien geprüft, {summe} Meldungen, {offen} Hinweise, {defekt} nicht lesbar")
    return 2 if defekt else 1 if summe else 0


def deepl(ziel, zeilen, kopfzeile):
    paare = [(z["de"], z["en"]) for z in zeilen if z["en"]]
    try:
        with open(ziel, "x", encoding="utf-8", newline="") as f:
            w = csv.writer(f)
            if kopfzeile:
                w.writerow(["Source", "Target"])
            w.writerows(paare)
    except FileExistsError:
        raise Abbruch(f"{ziel} gibt es schon. Bitte einen neuen Dateinamen nehmen.")
    except OSError as e:
        raise Abbruch(f"{ziel}: nicht schreibbar ({e.strerror})")
    print(f"{len(paare)} Wortpaare geschrieben: {ziel}")
    return 0


def main():
    for kanal in (sys.stdout, sys.stderr):
        kanal.reconfigure(encoding="utf-8", errors="replace")
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--glossar", default=STANDARD, help="anderes Glossar benutzen (vor dem Befehl angeben)")
    u = p.add_subparsers(dest="was", required=True)
    u.add_parser("pruefen", help="das Glossar selbst prüfen")
    t = u.add_parser("texte", help="Texte gegen das Glossar prüfen")
    t.add_argument("dateien", nargs="+")
    d = u.add_parser("deepl", help="Wortpaare Deutsch-Englisch für DeepL schreiben")
    d.add_argument("ziel")
    d.add_argument("--kopfzeile", action="store_true", help="erste Zeile Source,Target")
    a = p.parse_args()

    zeilen = laden(a.glossar)
    fehler = glossar_fehler(zeilen)
    for f in fehler:
        print("FEHLER", f)
    if a.was == "pruefen":
        offen = sum(1 for z in zeilen if z["bn"] and z["bn_freigabe"] != "ja")
        print(f"{len(zeilen)} Einträge, {len(fehler)} Fehler, {offen} Bangla-Texte ohne Freigabe")
        return 1 if fehler else 0
    if fehler:
        return 2
    if not zeilen:
        print("Das Glossar ist noch leer. Geprüft werden nur Versprechen und Bangla.")
    if a.was == "texte":
        return texte(a.dateien, zeilen)
    return deepl(a.ziel, zeilen, a.kopfzeile)


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Abbruch as e:
        print("FEHLER", e)
        sys.exit(2)
