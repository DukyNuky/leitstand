/* Der Wecker: Störungen nach außen melden — und merken, wenn der Leitstand
   selbst verstummt.

   Zwei Wege, beide ab Werk aus:

   **ntfy** bekommt eine Nachricht bei einer neuen Störung, wenn eine
   schlimmer wird, wenn sie sich erledigt hat und — im eingestellten Takt —
   solange sie unquittiert offen steht.

   **Der Totmannschalter** ruft jede Minute eine Adresse bei einem fremden
   Dienst auf (Healthchecks und Verwandte). Bleibt der Aufruf aus, schlägt
   der dort Alarm. Gerufen wird nur, solange wirklich noch geprüft wird: ein
   Prozess, der lebt und nichts mehr misst, ist genau der Fall, für den es
   den Schalter gibt.

   Gearbeitet wird nicht mit Ereignissen, sondern mit einem **Abgleich**:
   gemerkt wird, was je Gegenstand zuletzt *zugestellt* wurde, und nach jedem
   Durchlauf wird das mit den offenen Störungen verglichen. Daraus folgt das
   Übrige von selbst — was nicht zugestellt werden konnte, ist beim nächsten
   Mal immer noch fällig; nach einem Neustart wird nichts wiederholt; und was
   sich staut, geht in *einer* Nachricht hinaus. Im Zweifel kommt eine
   Meldung doppelt (Zeitüberschreitung nach dem Annehmen), nie gar nicht.

   Die Einstellungen liegen in einer eigenen Datei neben dem Bestand, Rechte
   0600, und nicht unter `settings`: die stehen in /api/state, und den liest
   jeder. Ein ntfy-Thema ist auf einem offenen Server so gut wie ein
   Passwort, und mit der Adresse des Totmannschalters lässt sich ein totes
   System für lebendig erklären. */

import fs from "node:fs";
import { mask } from "./secrets.js";

const SEV = { ok: 0, info: 1, warn: 2, crit: 3 };
const WORT = { warn: "Warnung", crit: "Kritisch" };
const MIN = 60_000;

export const VORGABE = {
  an: false, server: "", thema: "", token: null,
  min: "crit",                 /* ab welcher Schwere gemeldet wird */
  wiederholen: 240,            /* Minuten bis zur Erinnerung, 0 = nie */
  totmann: false, totmann_url: ""
};

/* Fristen, die keine Betriebsentscheidung sind und deshalb nicht in der
   Oberfläche stehen. */
const FRISTEN = {
  zeitlimit: 10_000,           /* je Aufruf nach außen */
  /* So lange muss ein Gegenstand am Stück in Ordnung sein, bevor Entwarnung
     kommt. Ein System, das alle paar Runden wegbricht, ist eine Störung und
     nicht zwanzig. */
  stabil: 60_000,
  /* Wechselt nur die Ursache bei gleicher Schwere, höchstens so oft. */
  ursache: 10 * MIN,
  /* Alarmflut: so viele Nachrichten gehen sofort, danach eine je `nachschub`.
     Verloren geht nichts — es sammelt sich in der nächsten. */
  schub: 5, nachschub: 2 * MIN,
  /* Nach einem Fehlschlag: 15 s, 30 s, … höchstens fünf Minuten. */
  erneut: 15_000, erneutMax: 5 * MIN,
  totmann: MIN
};

export class AlarmFehler extends Error {}

export class Alarm {
  constructor(datei, standDatei, { fristen = {}, jetzt = Date.now } = {}) {
    this.datei = datei;
    this.standDatei = standDatei;
    this.fristen = { ...FRISTEN, ...fristen };
    this.jetzt = jetzt;
    this.cfg = { ...VORGABE };
    this.defekt = null;                           /* Einstellungen nicht lesbar */
    this.gemeldet = new Map();                    /* Gegenstand -> was zuletzt zugestellt wurde */
    this.zuletzt = null;
    this.fehler = null;                           /* { text, seit } der laufenden Pechsträhne */
    this.fehlschlaege = 0;
    this.sperreBis = 0;
    this.vorrat = this.fristen.schub; this.vorratStand = this.jetzt();
    this.wartend = 0;
    this.laeuft = null;                           /* die Zustellung, die gerade unterwegs ist */
    this.tot = { zuletzt: null, versuch: 0, fehler: null, ausgesetzt: false, laeuft: null };
    this.#lies();
  }

  /* ---------- Ablage ---------- */
  #lies() {
    try {
      const d = JSON.parse(fs.readFileSync(this.datei, "utf8"));
      const cfg = saeubere({ ...VORGABE, ...d });
      const grund = pruefe(cfg);
      /* Eine krumme Datei darf den Dienst nicht aufhalten — aber auch nicht
         still dazu führen, dass niemand mehr geweckt wird. */
      if (grund) { this.defekt = grund; cfg.an = false; cfg.totmann = false; }
      this.cfg = cfg;
    } catch (e) {
      if (e.code !== "ENOENT") this.defekt = "Die Einstellungen der Benachrichtigung sind nicht lesbar.";
    }
    if (this.defekt) console.error("[alarm]", this.defekt);
    try {
      const d = JSON.parse(fs.readFileSync(this.standDatei, "utf8"));
      for (const [k, v] of d.gemeldet || []) if (v && typeof v === "object") this.gemeldet.set(k, v);
      this.zuletzt = d.zuletzt || null;
    } catch { /* noch nie etwas gemeldet, oder unlesbar: dann wird einmal alles Offene gemeldet */ }
    this.geschrieben = this.#standText();
  }
  #standText() { return JSON.stringify({ zuletzt: this.zuletzt, gemeldet: [...this.gemeldet] }); }
  #merke() {
    const text = this.#standText();
    if (text === this.geschrieben) return;
    try { schreibe(this.standDatei, text); this.geschrieben = text; }
    catch (e) { console.error("[alarm] Stand nicht schreibbar:", e.code || "Fehler"); }
  }

  /* ---------- Einstellungen ---------- */

  /* Für die Verwaltung. Das Token verlässt den Dienst nur maskiert. */
  einstellung() { return { ...this.cfg, token: this.cfg.token ? mask(this.cfg.token) : null }; }

  setze(body) {
    const { cfg, hinweis } = this.#zusammen(body);
    const grund = pruefe(cfg);
    if (grund) throw new AlarmFehler(grund);
    schreibe(this.datei, JSON.stringify(cfg, null, 2));
    this.cfg = cfg;
    this.defekt = null;
    /* Neues Ziel, neuer Versuch: der Fehler von eben gehört zum alten. */
    this.fehler = null; this.fehlschlaege = 0; this.sperreBis = 0;
    Object.assign(this.tot, { versuch: 0, fehler: null, ausgesetzt: false });
    return { einstellung: this.einstellung(), hinweis };
  }

  /* Eingaben auf den gespeicherten Stand legen. Das Token gehört zu dem
     Server, für den es hinterlegt wurde: ändert sich der, wird es nicht
     mitgenommen — sonst genügte eine geänderte Adresse, um es sich zuschicken
     zu lassen. Leer heißt „unverändert", ausdrücklich `null` „entfernen". */
  #zusammen(body = {}) {
    const neu = {};
    for (const k of Object.keys(VORGABE)) if (k !== "token" && body[k] !== undefined) neu[k] = body[k];
    const cfg = saeubere({ ...this.cfg, ...neu });
    let hinweis = null;
    if (body.token) cfg.token = String(body.token).trim();
    else if (body.token === null) cfg.token = null;
    else if (this.cfg.token && herkunft(cfg.server) !== herkunft(this.cfg.server)) {
      cfg.token = null;
      hinweis = "Der Server ist ein anderer als der gespeicherte. Das hinterlegte Token geht nur an den, "
        + "für den es eingetragen wurde — braucht der neue eines, bitte eingeben.";
    }
    return { cfg, hinweis };
  }

  /* Der Test-Knopf: dieselben Wege wie im Betrieb, mit dem, was im Formular
     steht. Gespeichert wird nichts. */
  async teste(body) {
    const { cfg, hinweis } = this.#zusammen(body);
    if (body.kanal === "totmann") {
      const grund = !cfg.totmann_url ? "Es ist keine Adresse eingetragen." : pruefe({ ...cfg, an: false, totmann: true });
      if (grund) throw new AlarmFehler(grund);
      const r = await rufe(cfg.totmann_url, {}, this.fristen.zeitlimit);
      return r.fehler ? { ok: false, detail: r.fehler } : { ok: true, detail: "Der Healthcheck hat den Aufruf angenommen." };
    }
    const grund = pruefe({ ...cfg, an: true, totmann: false });
    if (grund) throw new AlarmFehler(grund);
    const fehler = await ntfy(cfg, { title: "Leitstand: Test", priority: 3, tags: ["bell"],
      message: "So sieht eine Meldung des Leitstands aus. Es liegt nichts an — jemand hat auf „Test senden“ gedrückt." }, this.fristen.zeitlimit);
    return { ok: !fehler, detail: fehler || "Zugestellt — jetzt sollte sich das Telefon melden.", hinweis };
  }

  /* Was jeder sehen darf: ob gemeldet wird und ob es ankommt. Nicht: wohin. */
  info() {
    return {
      an: this.cfg.an, kanal: this.cfg.an ? "ntfy" : null, min: this.cfg.min, wiederholen: this.cfg.wiederholen,
      zuletzt: this.zuletzt, fehler: this.fehler, wartend: this.wartend, gemeldet: this.gemeldet.size, defekt: this.defekt,
      totmann: { an: this.cfg.totmann, zuletzt: this.tot.zuletzt, fehler: this.tot.fehler, ausgesetzt: this.tot.ausgesetzt }
    };
  }

  /* ---------- Betrieb ---------- */
  start(engine) {
    if (this.uhr) return;
    this.beendet = false;
    this.uhr = setInterval(() => this.#totmann(engine), this.fristen.totmann);
    this.uhr.unref?.();
  }
  stop() { this.beendet = true; clearInterval(this.uhr); this.uhr = null; clearTimeout(this.wecker); this.wecker = null; }

  /* Nach jedem Durchlauf. Kehrt sofort zurück und wirft nie: ein hängender
     Push-Dienst darf die Überwachung nicht aufhalten. */
  abgleich(engine) {
    try {
      this.#totmann(engine);
      this.#pruefeAus(engine);
    } catch (e) { console.error("[alarm] Abgleich gescheitert:", e); }
  }

  #pruefeAus(engine) {
    clearTimeout(this.wecker); this.wecker = null;
    if (!this.cfg.an) {
      /* Abgeschaltet heißt auch vergessen. Wer später wieder einschaltet,
         bekommt einen Überblick über das, was dann offen ist. */
      this.wartend = 0; this.fehler = null;
      if (this.gemeldet.size) { this.gemeldet.clear(); this.#merke(); }
      return;
    }
    if (this.laeuft) return;                      /* danach wird erneut abgeglichen */

    const t = this.jetzt();
    const { faellig, spaeter } = this.#faellig(engine, t);
    this.#merke();
    this.wartend = faellig.length;
    if (!faellig.length) { if (spaeter < Infinity) this.#wecke(engine, spaeter - t); return; }

    if (this.sperreBis > t) return this.#wecke(engine, this.sperreBis - t);
    const nach = Math.floor((t - this.vorratStand) / this.fristen.nachschub);
    if (nach > 0) {
      this.vorrat = Math.min(this.fristen.schub, this.vorrat + nach);
      this.vorratStand += nach * this.fristen.nachschub;
    }
    if (this.vorrat < 1) return this.#wecke(engine, this.vorratStand + this.fristen.nachschub - t);
    if (this.vorrat === this.fristen.schub) this.vorratStand = t;
    this.vorrat--;

    this.laeuft = this.#stelleZu(engine, faellig)
      .catch(e => console.error("[alarm] Zustellung gescheitert:", e.code || e.name))
      .finally(() => { this.laeuft = null; });
  }

  async #stelleZu(engine, faellig) {
    const vorher = this.fehler?.text || null;
    const fehler = await ntfy(this.cfg, formuliere(faellig), this.fristen.zeitlimit);
    const t = this.jetzt();
    if (fehler) {
      this.fehlschlaege++;
      const warte = Math.min(this.fristen.erneutMax, this.fristen.erneut * 2 ** (this.fehlschlaege - 1));
      this.sperreBis = t + warte;
      this.vorrat = Math.min(this.fristen.schub, this.vorrat + 1);   /* nichts hinausgegangen, nichts verbraucht */
      this.fehler = { text: fehler, seit: this.fehler?.seit || new Date(t).toISOString() };
      if (fehler !== vorher) console.error(`[alarm] nicht zugestellt: ${fehler}`);
      this.#wecke(engine, warte);
    } else {
      for (const f of faellig) { if (f.danach) this.gemeldet.set(f.key, f.danach); else this.gemeldet.delete(f.key); }
      this.zuletzt = new Date(t).toISOString();
      this.fehler = null; this.fehlschlaege = 0; this.sperreBis = 0; this.wartend = 0;
      this.#merke();
      if (vorher) console.log("[alarm] wird wieder zugestellt");
      this.#wecke(engine, 0);                     /* steht als Nächstes eine Erinnerung oder Entwarnung an? */
    }
    if ((this.fehler?.text || null) !== vorher) engine.announce();
  }

  /* Zwischen zwei Durchläufen nachsehen — nötig bei langem Prüfabstand.
     Während eines Durchlaufs nicht: da ist die Bündelung nach Standort noch
     nicht fertig, und aus einer Meldung würden zwölf. */
  #wecke(engine, ms) {
    clearTimeout(this.wecker);
    if (this.beendet) return;
    this.wecker = setTimeout(() => { if (!engine.laufend) this.abgleich(engine); }, Math.max(20, ms));
    this.wecker.unref?.();
  }

  /* Was gerade gemeldet gehört, und wann frühestens wieder etwas ansteht. */
  #faellig(engine, t) {
    const { min, wiederholen } = this.cfg;
    const { stabil, ursache } = this.fristen;
    const faellig = [], offen = new Set();
    let spaeter = Infinity;
    const bald = wann => { spaeter = Math.min(spaeter, wann); };

    for (const inc of engine.incidents.values()) {
      const key = `${inc.kind || "host"}:${inc.host}`;
      offen.add(key);
      let e = this.gemeldet.get(key);
      /* Zwischendurch lange genug in Ordnung gewesen (in einer Ruhezeit, in
         der auch keine Entwarnung hinausging): dann ist das hier neu. */
      if (e?.okSeit && Date.parse(inc.first) - e.okSeit >= stabil) { this.gemeldet.delete(key); e = null; }
      if (e) e.okSeit = null;
      if (inc.suppressedBy || engine.ruht(inc.kind, inc.host)) continue;

      const danach = { sev: inc.sev, rule: inc.rule, titel: inc.title, name: name(engine, inc), seit: e?.seit || inc.first, zuletzt: t, okSeit: null };
      if (SEV[inc.sev] < SEV[min]) {
        if (!e) continue;
        e.milderSeit ||= t;
        if (t - e.milderSeit >= stabil) faellig.push({ art: "milder", key, inc, e, danach: null });
        else bald(e.milderSeit + stabil);
        continue;
      }
      if (e) e.milderSeit = null;
      if (inc.ack) continue;                      /* jemand sieht hin */
      if (!e) faellig.push({ art: "neu", key, inc, danach });
      else if (SEV[inc.sev] > SEV[e.sev]) faellig.push({ art: "schlimmer", key, inc, e, danach });
      else if (inc.rule !== e.rule) {
        if (t - e.zuletzt >= ursache) faellig.push({ art: "anders", key, inc, e, danach });
        else bald(e.zuletzt + ursache);
      } else if (wiederholen > 0) {
        if (t - e.zuletzt >= wiederholen * MIN) faellig.push({ art: "erinnerung", key, inc, e, danach });
        else bald(e.zuletzt + wiederholen * MIN);
      }
    }

    for (const [key, e] of this.gemeldet) {
      if (offen.has(key)) continue;
      const i = key.indexOf(":"), art = key.slice(0, i), id = key.slice(i + 1);
      const status = zustandVon(engine, art, id);
      /* Entfernt oder von der Überwachung ausgenommen: darüber lässt sich
         nichts mehr sagen, auch nicht „wieder in Ordnung". */
      if (status === null) { this.gemeldet.delete(key); continue; }
      if (status === "unknown") continue;
      if (status === "warn" || status === "crit") { e.okSeit = null; continue; }
      e.okSeit ||= t;
      if (engine.ruht(art, id)) continue;
      if (t - e.okSeit >= stabil) faellig.push({ art: "entwarnung", key, e, status, danach: null });
      else bald(e.okSeit + stabil);
    }
    return { faellig, spaeter };
  }

  /* ---------- Totmannschalter ---------- */
  #totmann(engine) {
    const { totmann, totmann_url } = this.cfg, tot = this.tot, t = this.jetzt();
    if (!totmann || !totmann_url || tot.laeuft) return;
    const abstand = (engine.inv.settings.interval || 15) * 1000;
    const lauf = engine.lastRun ? Date.parse(engine.lastRun) : 0;
    tot.ausgesetzt = t - lauf > 2 * abstand + 2 * MIN;
    if (tot.ausgesetzt || t - tot.versuch < this.fristen.totmann * 0.9) return;
    tot.versuch = t;
    tot.laeuft = rufe(totmann_url, {}, this.fristen.zeitlimit).then(r => {
      if (r.fehler) {
        if (r.fehler !== tot.fehler?.text) console.error(`[totmann] Aufruf gescheitert: ${r.fehler}`);
        tot.fehler = { text: r.fehler, seit: tot.fehler?.seit || new Date().toISOString() };
      } else { tot.fehler = null; tot.zuletzt = new Date().toISOString(); }
    }).finally(() => { tot.laeuft = null; });
  }
}

/* ---------- Einstellungen prüfen ---------- */

const herkunft = u => { try { return new URL(u).origin; } catch { return null; } };

function saeubere(c) {
  const w = Math.round(Number(c.wiederholen));
  return {
    an: c.an === true, server: String(c.server ?? "").trim(), thema: String(c.thema ?? "").trim(),
    token: c.token ? String(c.token) : null,
    min: c.min, wiederholen: Number.isFinite(w) ? w : NaN,
    totmann: c.totmann === true, totmann_url: String(c.totmann_url ?? "").trim()
  };
}

/* Gibt den Grund zurück, warum es so nicht geht — oder null. */
export function pruefe(c) {
  const adresse = (u, was) => {
    let x;
    try { x = new URL(u); } catch { return `${was} braucht eine vollständige Adresse mit https:// oder http://.`; }
    if (!["http:", "https:"].includes(x.protocol)) return `${was} muss mit https:// oder http:// anfangen.`;
    if (x.username || x.password) return `${was} darf keine Zugangsdaten in der Adresse tragen — dafür gibt es das Token.`;
    return null;
  };
  if (c.an && !c.server) return "Zum Einschalten fehlt der ntfy-Server.";
  if (c.server) {
    const g = adresse(c.server, "Der ntfy-Server");
    if (g) return g;
    /* An `…/thema` geschickt, nähme ntfy die ganze Nachricht als rohen Text. */
    const x = new URL(c.server);
    if (x.pathname !== "/" || x.search) return "Beim ntfy-Server gehört nur die Adresse hin, das Thema hat sein eigenes Feld.";
  }
  if (c.an && !c.thema) return "Zum Einschalten fehlt das Thema.";
  if (c.thema && !/^[-_A-Za-z0-9]{1,64}$/.test(c.thema))
    return "Das Thema darf nur Buchstaben ohne Umlaute, Ziffern, - und _ enthalten, höchstens 64 Zeichen.";
  /* Der Wert geht in eine Kopfzeile. Ein Umbruch darin ließe den Aufruf mit
     einer Meldung scheitern, in der das Token im Klartext steht. */
  if (c.token && !/^[\x21-\x7e]{1,500}$/.test(c.token)) return "Das Token enthält Zeichen, die dort nicht hingehören.";
  if (!["warn", "crit"].includes(c.min)) return "Die Mindestschwere ist „warn“ oder „crit“.";
  if (!(c.wiederholen === 0 || (c.wiederholen >= 5 && c.wiederholen <= 10080)))
    return "Der Wiederholtakt liegt zwischen 5 und 10080 Minuten — oder 0 für „nie“.";
  if (c.totmann && !c.totmann_url) return "Für den Totmannschalter fehlt die Adresse des Healthchecks.";
  if (c.totmann_url) { const g = adresse(c.totmann_url, "Der Healthcheck"); if (g) return g; }
  return null;
}

function schreibe(datei, text) {
  const tmp = datei + ".tmp";
  fs.writeFileSync(tmp, text, { mode: 0o600 });
  fs.renameSync(tmp, datei);
}

/* ---------- Nach außen ----------
   Umleitungen werden nicht verfolgt, sonst ginge das Token an eine Adresse,
   die niemand eingetragen hat. Zertifikate werden geprüft, anders als bei den
   Geräten im eigenen Netz. Und kein Fehlertext wird durchgereicht: die von
   `fetch` zitieren Adresse und Kopfzeilen. */
async function rufe(url, init, zeitlimit) {
  try {
    const res = await fetch(url, { ...init, redirect: "manual", signal: AbortSignal.timeout(zeitlimit),
      headers: { "user-agent": "leitstand/0.1", ...init.headers } });
    let text = "";
    for await (const teil of res.body || []) { text += Buffer.from(teil).toString("utf8"); if (text.length > 20_000) break; }
    return res.status >= 200 && res.status < 300 ? { text } : { fehler: httpText(res.status) };
  } catch (e) { return { fehler: netzText(e, zeitlimit) }; }
}

async function ntfy(cfg, nachricht, zeitlimit) {
  const r = await rufe(cfg.server, {
    method: "POST", body: JSON.stringify({ topic: cfg.thema, ...nachricht }),
    headers: { "content-type": "application/json", ...(cfg.token ? { authorization: `Bearer ${cfg.token}` } : {}) }
  }, zeitlimit);
  if (r.fehler) return r.fehler;
  /* Eine beliebige Webseite antwortet auf alles mit 200. Angenommen hat die
     Nachricht nur, wer sie als solche zurückgibt. */
  try { if (JSON.parse(r.text).event === "message") return null; } catch {}
  return "Unter dieser Adresse antwortet jemand, aber kein ntfy.";
}

function httpText(s) {
  if (s >= 300 && s < 400) return `Die Adresse leitet weiter (${s}) — bitte die endgültige eintragen.`;
  if (s === 401 || s === 403) return `Abgelehnt (${s}) — Token und Rechte am Thema prüfen.`;
  if (s === 404) return "Nicht gefunden (404) — Adresse prüfen.";
  if (s === 429) return "Der Dienst nimmt gerade nichts mehr an (429) — Kontingent erschöpft.";
  return s >= 500 ? `Der Dienst meldet einen Fehler (${s}).` : `Abgelehnt (${s}).`;
}
function netzText(e, zeitlimit) {
  if (e.name === "TimeoutError" || e.name === "AbortError") return `Keine Antwort nach ${zeitlimit / 1000} s.`;
  const code = String(e.cause?.code || e.code || "");
  if (code === "ECONNREFUSED") return "Verbindung abgewiesen.";
  if (code === "ENOTFOUND" || code === "EAI_AGAIN") return "Name nicht auflösbar.";
  if (code === "EHOSTUNREACH" || code === "ENETUNREACH") return "Netz oder Host nicht erreichbar.";
  if (/CERT|SELF_SIGNED|VERIFY/.test(code)) return `Dem Zertifikat ist nicht zu trauen (${code}).`;
  return /^[A-Z_]{3,40}$/.test(code) ? `Verbindung gescheitert (${code}).` : "Verbindung gescheitert.";
}

/* ---------- Wortlaut ---------- */

function name(engine, inc) {
  if (inc.kind === "site") return `Standort ${engine.inv.sites.find(s => s.id === inc.host)?.name || inc.host}`;
  if (inc.kind === "tunnel") return `Tunnel ${inc.host}`;
  return engine.inv.hosts.find(h => h.id === inc.host)?.name || inc.host;
}

/* null: gibt es nicht (mehr) oder wird nicht überwacht. */
function zustandVon(engine, art, id) {
  if (art === "site") return engine.inv.sites.some(s => s.id === id) ? "ok" : null;
  if (art === "tunnel") return engine.tunnels.get(id)?.status ?? null;
  return engine.inv.hosts.some(h => h.id === id && h.monitor !== false) ? engine.hosts.get(id)?.status ?? null : null;
}

function uhrzeit(wann) {
  const d = new Date(wann), heute = new Date().toDateString() === d.toDateString();
  const t = d.toLocaleTimeString("de-DE", { hour: "2-digit", minute: "2-digit" });
  return heute ? t : `${d.toLocaleDateString("de-DE", { day: "2-digit", month: "2-digit" })} ${t}`;
}

/* Eine Zeile zum Überfliegen und ein Text für den, der sie antippt. */
function satz({ art, key, inc, e, status }) {
  const wort = inc && WORT[inc.sev];
  switch (art) {
    case "neu":        return [`${wort}: ${inc.title}`, `Seit ${uhrzeit(inc.first)}.`];
    case "schlimmer":  return [`Jetzt ${wort.toLowerCase()}: ${inc.title}`, `Zuvor gemeldet: ${e.titel}. Gestört seit ${uhrzeit(e.seit)}.`];
    case "anders":     return [`${wort}: ${inc.title}`, `Andere Ursache als zuvor gemeldet (${e.titel}). Gestört seit ${uhrzeit(e.seit)}.`];
    case "erinnerung": return [`Weiterhin ${wort.toLowerCase()}: ${inc.title}`, `Seit ${uhrzeit(e.seit)} offen und nicht quittiert.`];
    case "milder":     return [`Nicht mehr kritisch: ${e.name}`, `Es bleibt eine Warnung: ${inc.title}.`];
    default:           return key.startsWith("site:")
      ? [`Wieder erreichbar: ${e.name}`, `Still seit ${uhrzeit(e.seit)}, wieder da seit ${uhrzeit(e.okSeit)}. Was dort noch klemmt, wird einzeln gemeldet.`]
      : status === "ok"
      ? [`Wieder in Ordnung: ${e.name}`, `Gemeldet war: ${e.titel}. Gestört seit ${uhrzeit(e.seit)}, in Ordnung seit ${uhrzeit(e.okSeit)}.`]
      : [`Nicht mehr messbar: ${e.name}`, `Gemeldet war: ${e.titel}. Zurzeit läuft dort keine auswertbare Prüfung — das ist keine Entwarnung.`];
  }
}

const RANG = { schlimmer: 0, neu: 0, anders: 1, erinnerung: 2, milder: 3, entwarnung: 4 };
const kurz = (s, n) => (s.length > n ? s.slice(0, n - 1) + "…" : s);

/* Eine Meldung oder zwanzig: hinaus geht immer genau eine Nachricht. */
export function formuliere(faellig) {
  const liste = [...faellig].sort((a, b) => RANG[a.art] - RANG[b.art] || SEV[b.inc?.sev] - SEV[a.inc?.sev] || 0);
  const ernst = liste.filter(f => RANG[f.art] < 2 && f.inc.sev === "crit").length;
  const gut = liste.every(f => RANG[f.art] >= 3);
  const kopf = { priority: ernst ? 5 : liste.some(f => f.art === "erinnerung" && f.inc.sev === "crit") ? 4 : 3,
    tags: [ernst ? "rotating_light" : gut ? "white_check_mark" : "warning"] };

  if (liste.length === 1) {
    const f = liste[0], [titel, text] = satz(f);
    const mehr = f.inc && f.inc.note && !f.inc.title.includes(f.inc.note) ? kurz(f.inc.note, 500) + "\n" : "";
    return { title: kurz(titel, 200), message: mehr + kurz(text, 800), ...kopf };
  }
  const zahl = (arten, ein, viele) => {
    const n = liste.filter(f => arten.includes(f.art)).length;
    return n ? `${n} ${n === 1 ? ein : viele}` : null;
  };
  const teile = [zahl(["neu"], "neue Störung", "neue Störungen"), zahl(["schlimmer", "anders"], "verändert", "verändert"),
    zahl(["erinnerung"], "weiter offen", "weiter offen"), zahl(["milder", "entwarnung"], "Entwarnung", "Entwarnungen")].filter(Boolean);
  const zeilen = liste.slice(0, 12).map(f => `• ${kurz(satz(f)[0], 200)}`);
  if (liste.length > 12) zeilen.push(`… und ${liste.length - 12} weitere — vollständig in der Oberfläche.`);
  return { title: `Leitstand: ${teile.join(", ")}`, message: zeilen.join("\n"), ...kopf };
}
