/* Wer die Verwaltung bedienen darf.

   Ansehen darf den Stand jeder, der den Dienst erreicht. Ändern — und
   alles unter /api/admin/ — braucht eine Anmeldung: von hier aus lassen
   sich beliebige Adressen im ganzen Netz anwählen, und die hinterlegten
   Zugangsdaten gehen an die Adressen, die im Bestand stehen.

   Ein Passwort, keine Benutzer. Beim ersten Start wird es erzeugt und
   genau einmal ins Protokoll geschrieben; abgelegt ist nur seine
   Ableitung. Ein offenes „bitte Passwort vergeben" gibt es nicht: das
   könnte jeder beantworten, der zuerst da ist.

   `zugang.json` liegt neben dem Bestand. Sitzungen stehen als Prüfsumme
   darin, damit sie einen Neustart überleben, ohne dass die Datei selbst
   als Anmeldung taugt. */

import fs from "node:fs";
import crypto from "node:crypto";
import { promisify } from "node:util";

const scrypt = promisify(crypto.scrypt);
const SITZUNG_MS = 30 * 86400_000;
const FREI = 5;                                   /* Fehlversuche ohne Wartezeit */
export const MINDESTLAENGE = 10;
export const KEKS = "leitstand_sitzung";

const summe = t => crypto.createHash("sha256").update(String(t)).digest("hex");
/* Ohne 0/O und 1/l/I — das Passwort wird aus einem Protokoll abgetippt. */
const ZEICHEN = "abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const erzeuge = () => Array.from({ length: 20 }, () => ZEICHEN[crypto.randomInt(ZEICHEN.length)]).join("");

export class Zugang {
  constructor(file, { melde = console.log } = {}) {
    this.file = file;
    this.stand = null;                            /* Änderungszeit der gelesenen Datei */
    this.daten = null;
    this.versuche = new Map();                    /* Adresse -> { n, bis } */
    this.#lies();
    if (!this.daten) {
      const neu = this.setzeNeu();
      melde(`\nAnmeldung für die Verwaltung eingerichtet. Passwort: ${neu}\n`
        + `Es steht nur dieses eine Mal hier; ändern lässt es sich unter Verwaltung.\n`);
    }
  }

  /* Die Datei kann sich unter dem laufenden Dienst ändern: `cli.js
     passwort` setzt von außen ein neues Passwort. */
  #lies() {
    let zeit;
    try { zeit = fs.statSync(this.file).mtimeMs; } catch { zeit = null; }
    if (zeit !== null && zeit === this.stand) return;
    this.stand = zeit;
    if (zeit === null) return;                    /* gelöscht: der bekannte Stand gilt weiter */
    try {
      const d = JSON.parse(fs.readFileSync(this.file, "utf8"));
      if (d?.salz && d?.hash) this.daten = { salz: d.salz, hash: d.hash, sitzungen: d.sitzungen || {} };
    } catch (e) { console.error("[zugang] nicht lesbar:", e.message); }
  }
  #schreibe() {
    const tmp = this.file + ".tmp";
    fs.writeFileSync(tmp, JSON.stringify(this.daten, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, this.file);
    this.stand = fs.statSync(this.file).mtimeMs;
  }

  /* Neues Passwort; alle bisherigen Sitzungen enden damit. */
  setzeNeu(passwort = erzeuge()) {
    const salz = crypto.randomBytes(16).toString("hex");
    this.daten = { salz, hash: crypto.scryptSync(passwort, salz, 64).toString("hex"), sitzungen: {} };
    this.#schreibe();
    return passwort;
  }

  async stimmt(passwort) {
    this.#lies();
    const { salz, hash } = this.daten;
    const ist = await scrypt(String(passwort ?? ""), salz, 64);
    return crypto.timingSafeEqual(ist, Buffer.from(hash, "hex"));
  }

  /* Wie viele Sekunden diese Adresse noch warten muss. */
  sperre(adresse) {
    const v = this.versuche.get(adresse);
    return v && v.bis > Date.now() ? Math.ceil((v.bis - Date.now()) / 1000) : 0;
  }

  async anmelden(passwort, adresse = "") {
    /* Gezählt wird vor dem Rechnen: gleichzeitig abgeschickte Versuche
       sollen einander sehen und nicht alle beim selben Stand anfangen. */
    if (this.versuche.size > 1000) this.versuche.clear();
    const n = (this.versuche.get(adresse)?.n || 0) + 1;
    this.versuche.set(adresse, { n, bis: n >= FREI ? Date.now() + Math.min(300, 2 ** (n - FREI) * 5) * 1000 : 0 });
    if (!(await this.stimmt(passwort))) return null;
    this.versuche.delete(adresse);
    return this.neueSitzung();
  }

  neueSitzung() {
    const jetzt = Date.now();
    for (const [k, bis] of Object.entries(this.daten.sitzungen)) if (bis < jetzt) delete this.daten.sitzungen[k];
    const token = crypto.randomBytes(32).toString("base64url");
    this.daten.sitzungen[summe(token)] = jetzt + SITZUNG_MS;
    this.#schreibe();
    return token;
  }
  gilt(token) {
    if (!token) return false;
    this.#lies();
    return (this.daten.sitzungen[summe(token)] || 0) > Date.now();
  }
  abmelden(token) {
    if (!token || !this.gilt(token)) return;
    delete this.daten.sitzungen[summe(token)];
    this.#schreibe();
  }
}

/* ---------- Rund um die Anfrage ---------- */

export function sitzungAus(req) {
  for (const teil of String(req.headers.cookie || "").split(";")) {
    const i = teil.indexOf("=");
    if (i > 0 && teil.slice(0, i).trim() === KEKS) return teil.slice(i + 1).trim();
  }
  return null;
}

export function keks(req, token) {
  const sicher = String(req.headers["x-forwarded-proto"] || "").split(",")[0].trim() === "https";
  return `${KEKS}=${token || ""}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${token ? SITZUNG_MS / 1000 : 0}${sicher ? "; Secure" : ""}`;
}

/* Kommt ein schreibender Aufruf von einer fremden Seite?

   Ein Browser schickt bei jedem schreibenden Aufruf die Herkunft mit, und
   eine Seite kann sie nicht fälschen. Fehlt sie, war es kein Browser
   (curl, ein Skript) — dann entscheidet allein die Anmeldung. Hinter einem
   Reverse Proxy kann `Host` umgeschrieben sein, deshalb zählt auch
   `X-Forwarded-Host`; den kann eine fremde Seite ebenfalls nicht setzen. */
export function fremdeHerkunft(req) {
  const o = req.headers.origin;
  if (!o) return false;
  let host;
  try { host = new URL(o).host; } catch { return true; }
  const eigene = [req.headers.host, ...String(req.headers["x-forwarded-host"] || "").split(",")]
    .map(h => String(h || "").trim().toLowerCase()).filter(Boolean)
    /* Der Browser lässt den Standardport in der Herkunft weg, mancher
       Proxy schreibt ihn in den Hostnamen. */
    .flatMap(h => [h, h.replace(/:(80|443)$/, "")]);
  return !eigene.includes(host.toLowerCase());
}
