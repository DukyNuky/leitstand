/* HTTP-Server: Oberfläche ausliefern, Zustand liefern, Bestand pflegen.

   Endpunkte
     GET    /api/state            aktueller Zustand für die Oberfläche
     GET    /api/version          welche Fassung hier läuft (Commit, Zeitpunkt)
     GET    /api/stream           dasselbe als Server-Sent-Events
     GET    /api/verlauf/:id      Zeitreihe eines Systems — ?tage=7
     GET    /api/anmeldung        { angemeldet }
     POST   /api/anmeldung        { passwort } — setzt den Sitzungskeks
     PUT    /api/anmeldung        { alt, neu } — Passwort ändern
     DELETE /api/anmeldung        abmelden

   Ab hier nur angemeldet — ebenso jeder andere schreibende Aufruf:
     POST   /api/incidents/:id/ack        { on: true|false }
     POST   /api/hosts/:id/silence        { minutes: 120 } — 0 hebt auf
     GET    /api/admin/inventory  Bestand + maskierte Zugangsdaten
     POST   /api/admin/hosts      System anlegen
     PUT    /api/admin/hosts/:id  System ändern
     DELETE /api/admin/hosts/:id  System entfernen
     POST   /api/admin/sites | tunnels | links   (analog, mit PUT/DELETE)
     PUT    /api/admin/settings   Schwellwerte
     POST   /api/admin/credentials/:id    Zugangsdaten setzen
     DELETE /api/admin/credentials/:id
     POST   /api/admin/wartung    Wartungsfenster anlegen (Kennung vergibt der Dienst)
     PUT    /api/admin/wartung/:id
     DELETE /api/admin/wartung/:id
     GET    /api/admin/alarm      Benachrichtigung: Einstellungen, Token maskiert
     PUT    /api/admin/alarm      ändern — leeres Token heißt „unverändert", null „entfernen"
     POST   /api/admin/alarm/test Probemeldung mit dem, was im Formular steht — { kanal, … }
     POST   /api/admin/test       Verbindung prüfen, ohne zu speichern
     POST   /api/admin/diagnose   jeden Aufruf einzeln zeigen — { id }
     GET    /api/admin/staende    frühere Stände: Sicherung und Archiv
     POST   /api/admin/restore    einen davon zurückholen — { quelle }
     POST   /api/admin/reload     inventory.yaml neu einlesen
     POST   /api/admin/check      sofortigen Durchlauf auslösen  */

import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as Inv from "./inventory.js";
import { Secrets } from "./secrets.js";
import { Engine } from "./engine.js";
import { buildState } from "./api.js";
import { makeCollectors, TESTERS } from "./collectors/index.js";
import { Verlauf, verdichte, belegteReihen } from "./verlauf.js";
import { runCheck } from "./probe.js";
import { Zugang, sitzungAus, keks, fremdeHerkunft, MINDESTLAENGE } from "./zugang.js";
import { buildInfo } from "./version.js";
import { Alarm, AlarmFehler } from "./alarm.js";
import { normalizeWartung, ohneZiele, pruefeWartung, zeitraum } from "./wartung.js";
import { diagnoseHost, alsText } from "./diagnose.js";
import { ticketVergessen, speicherVergessen } from "./collectors/pmg.js";
import { speicherVergessen as mailcowVergessen } from "./collectors/mailcow.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const startedAt = new Date().toISOString();
const ROOT = path.resolve(here, "..");
/* Die Oberfläche liegt im Abbild neben dem Programm, im Arbeitsbaum eine
   Ebene darüber. LEITSTAND_UI schlägt beides. */
const UI = path.resolve(
  process.env.LEITSTAND_UI ||
  [path.join(ROOT, "ui"), path.resolve(ROOT, "..", "ui")].find(p => fs.existsSync(p)) ||
  path.resolve(ROOT, "..", "ui")
);

const MIME = { ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8", ".svg": "image/svg+xml", ".ico": "image/x-icon",
  ".json": "application/json; charset=utf-8", ".woff2": "font/woff2" };

export function createServer(opts = {}) {
  /* Pfade: ausdrücklich übergeben > Umgebungsvariable > Datei im
     Arbeitsverzeichnis > Datei neben dem Programm. So lassen sich mehrere
     Bestände nebeneinander betreiben, ohne das Repository anzufassen. */
  const pick = (given, env, name) => {
    if (given) return path.resolve(given);
    if (process.env[env]) return path.resolve(process.env[env]);
    const cwd = path.resolve(process.cwd(), name);
    if (fs.existsSync(cwd)) return cwd;
    return path.join(ROOT, name);
  };
  const invFile = pick(opts.inventory, "LEITSTAND_INVENTORY", "inventory.yaml");
  /* Zugangsdaten und Störungsstand liegen immer neben dem Bestand, zu dem
     sie gehören — sie werden erst im Betrieb angelegt, eine Suche nach
     vorhandenen Dateien würde sie am falschen Ort erzeugen. */
  const beside = name => path.join(path.dirname(invFile), name);
  const secFile = opts.secrets || process.env.LEITSTAND_SECRETS || beside("secrets.json");
  const stateFile = opts.state || process.env.LEITSTAND_STATE || beside("incidents.json");

  /* Erststart: fehlt der Bestand, wird er angelegt — als Vorlage dient die im
     Abbild mitgelieferte inventory.yaml, sonst ein leeres Gerüst. */
  const angelegt = Inv.ensure(invFile, opts.seed || process.env.LEITSTAND_SEED || path.join(ROOT, "inventory.yaml"));
  if (angelegt.created) console.log(`Bestand angelegt: ${invFile}${angelegt.seeded ? " (aus Vorlage)" : " (leeres Gerüst)"}`);

  /* Ein Auszug je Tag, an dem sich etwas geändert hat — und einer beim
     Start, damit auch ein Bestand im Archiv landet, der monatelang
     unverändert läuft. Schlägt es fehl, ist das kein Grund, die Änderung
     zu verwerfen: der Bestand steht dann trotzdem, nur der Auszug fehlt. */
  const behalten = Number(process.env.LEITSTAND_ARCHIV ?? 14);
  const archiviere = () => {
    if (behalten <= 0) return null;
    try { return Inv.archiviere(invFile, behalten); }
    catch (e) { console.warn("[archiv]", e.message); return null; }
  };
  archiviere();

  /* Wandert bei jedem Zustand mit in die Oberfläche. Ein leerer Bestand ist
     zweideutig: entweder ist wirklich noch nichts angelegt, oder der Dienst
     liest eine andere Ablage als beim letzten Mal — nach einem Redeploy mit
     anderem Volume etwa. Beides sieht gleich aus, und nur der Dienst kennt
     den Unterschied. Also sagt er ihn.

     Gezählt, nicht gelesen: diese Angabe hängt an jedem Zustand, und der
     geht alle 15 Sekunden an jeden offenen Reiter. Vierzehn YAML-Dateien
     dafür zu zerlegen wäre Arbeit für nichts — der Inhalt der Auszüge wird
     erst geholt, wenn jemand die Verwaltung öffnet. */
  const bestandInfo = () => ({
    datei: invFile,
    angelegt: angelegt.created,
    vorlage: !!angelegt.seeded,
    sicherung: fs.existsSync(Inv.backupPath(invFile)),
    staende: Inv.archivNamen(invFile).length
  });

  let inv = Inv.load(invFile);
  const secrets = new Secrets(secFile);

  /* `anmeldung: false` gibt es nur für den Aufruf aus dem Programm heraus
     (Tests) — bewusst nicht als Umgebungsvariable: ein Schalter, der den
     Schutz abstellt, bliebe irgendwann stehen. */
  const zugang = opts.anmeldung === false ? null
    : new Zugang(opts.zugang || process.env.LEITSTAND_ZUGANG || beside("zugang.json"));

  /* Zeitreihen liegen im selben Volume wie der Bestand, aber in einem
     eigenen Verzeichnis: sie wachsen, sie sind wertlos für eine
     Wiederherstellung, und sie gehören ausdrücklich nicht in das Archiv
     der Bestände. */
  const verlauf = new Verlauf(opts.verlauf || process.env.LEITSTAND_VERLAUF || beside("verlauf"), {
    takt: inv.settings.verlauf_takt, tage: inv.settings.verlauf_tage
  });
  verlauf.aufraeumen();

  /* Zwei Dateien: was eingestellt ist und was schon gemeldet wurde. Die
     zweite schreibt der Dienst laufend, die erste nur, wenn jemand etwas
     ändert — ein abgebrochener Schreibvorgang soll nicht beides kosten. */
  const alarm = new Alarm(opts.alarm || process.env.LEITSTAND_ALARM || beside("alarm.json"),
    beside("alarm-stand.json"), opts.alarmOptionen);

  const engine = new Engine(inv, { statePath: stateFile, collectors: makeCollectors(secrets), verlauf, alarm });

  /* Der Healthcheck fragt /api/version, damit ein Anzeigefehler keine
     Neustartschleife auslöst. Damit der Fehler trotzdem jemandem auffällt,
     wird er hier gezählt und ins Protokoll geschrieben — einmal je Meldung
     und danach höchstens alle zehn Minuten, denn gebaut wird bei jedem
     Durchlauf und für jeden Aufruf. */
  const bau = { fehler: 0, zuletzt: null, gestoert: false };
  let gemeldet = { text: null, zeit: 0 };
  const zustand = () => {
    try {
      const st = buildState(engine, secrets, bestandInfo());
      bau.gestoert = false;
      return st;
    } catch (e) {
      bau.fehler++; bau.zuletzt = new Date().toISOString(); bau.gestoert = true;
      if (gemeldet.text !== e.message || Date.now() - gemeldet.zeit > 600_000) {
        gemeldet = { text: e.message, zeit: Date.now() };
        console.error(`[zustand] lässt sich nicht zusammenbauen (${bau.fehler}. Fehler):`, e);
      }
      throw Object.assign(new Error("Der Zustand lässt sich nicht zusammenbauen — der Grund steht im Protokoll des Dienstes."), { gezaehlt: true });
    }
  };

  const clients = new Set();
  engine.onChange(() => {
    const payload = `data: ${JSON.stringify(zustand())}\n\n`;
    for (const res of clients) { try { res.write(payload); } catch {} }
  });

  /* Änderungen sind entweder ganz oder gar nicht wirksam: geändert wird
     eine Kopie, geprüft und geschrieben wird sie, und erst danach wird sie
     zum gültigen Bestand. Eine abgelehnte Änderung darf den laufenden
     Dienst nicht in einen halben Zustand bringen. */
  const commit = next => {
    Inv.save(invFile, next);
    archiviere();
    inv = next;
    engine.reload(inv);
    /* Sofort melden, nicht erst nach dem nächsten Durchlauf: ein neu
       angelegter Standort soll in der Oberfläche stehen, sobald er
       gespeichert ist — ungeprüft, aber sichtbar. */
    engine.announce();
    return next;
  };

  /* Ein Sammler, der sich etwas merkt, muss es auch wieder vergessen
     können. Der Mail Gateway hält ein Anmeldeticket und die zuletzt
     gelesenen Kennzahlen — nach geänderten Zugangsdaten wäre beides eine
     Auskunft über einen Zustand, den es nicht mehr gibt. */
  const vergiss = id => { ticketVergessen(id); speicherVergessen(id); mailcowVergessen(id); };

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, "http://x");
    const p = url.pathname;
    try {
      if (p.startsWith("/api/")) return await api(req, res, p, url);
      return serveStatic(res, p);
    } catch (e) {
      if (e instanceof Inv.InventoryError || e instanceof AlarmFehler) return json(res, 400, { error: e.message });
      if (!e.gezaehlt) console.error("[server]", e);
      /* Läuft die Antwort schon, lässt sich kein Fehler mehr hineinschreiben.
         Der Versuch würfe selbst — und risse den ganzen Dienst mit. */
      if (res.headersSent) return res.destroy();
      json(res, 500, { error: e.message });
    }
  });

  /* ---------- API ---------- */
  async function api(req, res, p, url) {
    const m = req.method;
    const schreibend = m !== "GET" && m !== "HEAD";

    if (schreibend) {
      if (fremdeHerkunft(req)) return json(res, 403, { error: "Aufruf von einer fremden Seite abgewiesen." });
      const hatRumpf = Number(req.headers["content-length"]) > 0 || req.headers["transfer-encoding"];
      if (hatRumpf && !/^application\/json\b/i.test(req.headers["content-type"] || ""))
        return json(res, 415, { error: "Erwartet wird application/json." });
    }
    if (p === "/api/anmeldung") return anmeldung(req, res, m);
    if ((schreibend || p.startsWith("/api/admin/")) && zugang && !zugang.gilt(sitzungAus(req)))
      return json(res, 401, { error: "Dafür ist eine Anmeldung nötig.", anmeldung: true });

    if (p === "/api/state" && m === "GET") return json(res, 200, zustand());

    /* Klein und ohne Messwerte — zum Nachsehen per curl und für den
       Abgleich nach einem Redeploy, ohne den ganzen Zustand zu holen. */
    if (p === "/api/version" && m === "GET")
      return json(res, 200, { ...buildInfo(), started: startedAt, uptimeSeconds: Math.round(process.uptime()), zustand: { ...bau } });

    if (p === "/api/stream" && m === "GET") {
      const erster = zustand();                   /* vor dem Kopf — danach gäbe es keine Fehlerantwort mehr */
      res.writeHead(200, {
        "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive",
        /* Für Reverse Proxies, die Antworten sonst puffern und den Strom
           damit erst beim Verbindungsende ausliefern. */
        "x-accel-buffering": "no"
      });
      res.write(`data: ${JSON.stringify(erster)}\n\n`);
      clients.add(res);
      /* Ein Kommentarzeichen alle 20 Sekunden. Der Browser wirft es weg,
         aber die Strecke bleibt in Bewegung: Mobilfunk-NAT und Proxies
         schließen eine stille Verbindung nach einer halben Minute, und
         zwar wortlos — die Seite hielte die Werte von vorhin dann für
         aktuell. Nötig ist das nur bei langem Prüfintervall; bei kurzem
         trägt ohnehin jeder Durchlauf. */
      const puls = setInterval(() => { try { res.write(": puls\n\n"); } catch {} }, opts.puls || 20000);
      if (puls.unref) puls.unref();
      req.on("close", () => { clearInterval(puls); clients.delete(res); });
      return;
    }

    /* Der Verlauf eines Gegenstands über Tage — die Frage, die nach jeder
       Störung kommt. Lesend und ohne Zugangsdaten, wie der Zustand selbst.
       Verdichtet wird serverseitig: eine Woche im Minutentakt sind 10 000
       Punkte, und kein Diagramm zeigt mehr als ein paar hundert davon. */
    let mm;
    if ((mm = p.match(/^\/api\/verlauf\/([^/]+)$/)) && m === "GET") {
      const id = decodeURIComponent(mm[1]);
      /* `system|schnittstelle` ist die Reihe einer einzelnen Schnittstelle.
         Der Strich trennt, weil er in keiner Kennung vorkommt — und weil
         die Reihe damit ohne Sonderfall in derselben Ablage liegt. */
      const strich = id.indexOf("|");
      const wirtId = strich > 0 ? id.slice(0, strich) : id;
      const ifName = strich > 0 ? id.slice(strich + 1) : null;
      const host = inv.hosts.find(h => String(h.id) === wirtId);
      const tunnel = ifName ? null : inv.tunnels.find(t => String(t.id) === id);
      if (!host && !tunnel) return json(res, 404, { error: `„${id}“ ist nicht angelegt.` });
      if (ifName && !host) return json(res, 404, { error: `„${wirtId}“ ist nicht angelegt.` });
      const art = ifName ? "i" : host ? "h" : "t";
      const tage = Math.min(90, Math.max(1, Number(url.searchParams.get("tage")) || 7));
      const roh = verlauf.reihe(id, { tage, art });
      const punkte = verdichte(roh, Math.min(2000, Math.max(200, Number(url.searchParams.get("punkte")) || 900)));
      return json(res, 200, {
        id, art: ifName ? "interface" : host ? "host" : "tunnel",
        name: ifName ? `${host.name || host.id} · ${ifName}` : host ? (host.name || host.id) : id,
        tage, takt: verlauf.takt,
        punkte, gemessen: roh.length, gezeigt: punkte.length,
        reihen: belegteReihen(roh),
        von: roh[0] ? new Date(roh[0].t * 1000).toISOString() : null,
        bis: roh.at(-1) ? new Date(roh.at(-1).t * 1000).toISOString() : null,
        ablage: verlauf.info()
      });
    }

    if ((mm = p.match(/^\/api\/incidents\/([^/]+)\/ack$/)) && m === "POST") {
      const body = await readJson(req);
      const inc = engine.ack(decodeURIComponent(mm[1]), body.on !== false);
      return inc ? json(res, 200, { ok: true }) : json(res, 404, { error: "Störung nicht gefunden" });
    }
    if ((mm = p.match(/^\/api\/hosts\/([^/]+)\/silence$/)) && m === "POST") {
      const body = await readJson(req);
      const minuten = body.minutes === undefined ? 120 : Number(body.minutes);
      if (!Number.isFinite(minuten) || minuten < 0 || minuten > 43200)
        return json(res, 400, { error: "Die Dauer muss zwischen 0 und 43200 Minuten (30 Tage) liegen." });
      const id = decodeURIComponent(mm[1]);
      if (![...inv.hosts, ...inv.tunnels, ...inv.sites].some(x => String(x.id) === id))
        return json(res, 404, { error: `„${id}“ ist nicht angelegt.` });
      const until = engine.silence(id, minuten);
      return json(res, 200, { ok: true, until });
    }

    /* ---- Verwaltung ---- */
    if (p === "/api/admin/inventory" && m === "GET")
      return json(res, 200, {
        ...inv,
        /* Die Prüfliste steht hier immer gefüllt — abgeleitete wie eigene.
           Ob sie *eigen* ist, sieht man ihr nicht an; die Verwaltung
           braucht es aber, sonst zeigte ihr Schalter etwas anderes an, als
           in der Datei steht. */
        hosts: inv.hosts.map(h => ({ ...h, checksEigen: Inv.eigeneChecks(h) })),
        credentials: secrets.maskedAll(), types: Inv.TYPES, file: invFile
      });

    if (p === "/api/admin/settings" && m === "PUT") {
      const body = await readJson(req);
      commit({ ...inv, settings: { ...inv.settings, ...body } });
      return json(res, 200, { ok: true, settings: inv.settings });
    }

    for (const key of ["hosts", "sites", "tunnels"]) {
      if (p === `/api/admin/${key}` && m === "POST") {
        const body = await readJson(req);
        if (!body.id) return json(res, 400, { error: "id fehlt" });
        if (inv[key].some(x => String(x.id) === String(body.id)))
          return json(res, 409, { error: `„${body.id}“ gibt es bereits.` });
        if (key === "sites") {
          const grund = Inv.pruefeKuerzel(body.short);
          if (grund) return json(res, 400, { error: grund });
          body.short = Inv.normalizeKuerzel(body.short);
        }
        if (key === "tunnels") {
          const grund = Inv.pruefeProbeIp(body.probe?.ip);
          if (grund) return json(res, 400, { error: `Gegenstelle im Tunnel: ${grund}` });
        }
        const item = key === "hosts" ? Inv.normalizeHost(stripEmptyChecks(body))
          : key === "tunnels" ? Inv.normalizeTunnel(body) : body;
        commit({ ...inv, [key]: [...inv[key], item] });
        return json(res, 201, { ok: true, item: inv[key].at(-1) });
      }
      if ((mm = p.match(new RegExp(`^/api/admin/${key}/([^/]+)$`)))) {
        const id = decodeURIComponent(mm[1]);
        const i = inv[key].findIndex(x => String(x.id) === id);
        if (i < 0) return json(res, 404, { error: "nicht gefunden" });

        if (m === "PUT") {
          const body = await readJson(req);
          const merged = { ...inv[key][i], ...body, id };
          /* Nur prüfen, wenn das Kürzel überhaupt Teil der Änderung ist —
             sonst könnte man einen Standort mit altem Kürzel nicht mehr
             anfassen, ohne ihn zugleich umbenennen zu müssen. */
          if (key === "sites" && "short" in body) {
            const grund = Inv.pruefeKuerzel(body.short);
            if (grund) return json(res, 400, { error: grund });
            merged.short = Inv.normalizeKuerzel(body.short);
          }
          /* Nur, wenn das Messziel Teil der Änderung ist — sonst ließe
             sich ein Tunnel mit krummem Eintrag nicht mehr anfassen,
             ohne ihn zugleich zu berichtigen. */
          if (key === "tunnels" && "probe" in body) {
            const grund = Inv.pruefeProbeIp(body.probe?.ip);
            if (grund) return json(res, 400, { error: `Gegenstelle im Tunnel: ${grund}` });
          }
          /* Der Tunnel wird hier mitgeräumt: löst man die Peer-Verknüpfung,
             schickt die Oberfläche `peer: null` — das gehört entfernt und
             nicht als null in die Bestandsdatei geschrieben. */
          const item = key === "hosts" ? Inv.normalizeHost(stripEmptyChecks(merged))
            : key === "tunnels" ? Inv.normalizeTunnel(merged) : merged;
          const list = inv[key].map((x, n) => (n === i ? item : x));
          commit({ ...inv, [key]: list });
          return json(res, 200, { ok: true, item: inv[key][i] });
        }

        if (m === "DELETE") {
          const next = { ...inv, [key]: inv[key].filter((_, n) => n !== i) };
          if (key === "hosts") {
            next.links = inv.links.map(g => ({ ...g, items: g.items.filter(it => it.host !== id) }));
          }
          const weg = key === "sites" ? { standorte: [id], systeme: inv.tunnels.filter(t => t.a === id || t.b === id).map(t => t.id) } : { systeme: [id] };
          next.wartung = ohneZiele(inv.wartung, weg);
          if (key === "sites") {
            const orphan = inv.hosts.filter(h => h.site === id).map(h => h.id);
            if (orphan.length) return json(res, 409, { error: `Standort trägt noch ${orphan.length} System(e): ${orphan.join(", ")}` });
            next.tunnels = inv.tunnels.filter(t => t.a !== id && t.b !== id);
          }
          commit(next);
          if (key === "hosts") { secrets.remove(id); vergiss(id); }   /* erst wenn der Bestand steht */
          return json(res, 200, { ok: true });
        }
      }
    }

    if (p === "/api/admin/links" && m === "PUT") {
      const body = await readJson(req);
      const links = (body.links || []).map(g => ({ ...g, items: (g.items || []).map(Inv.normalizeLink) }));
      commit({ ...inv, links });
      return json(res, 200, { ok: true, links: inv.links });
    }

    if ((mm = p.match(/^\/api\/admin\/credentials\/([^/]+)$/))) {
      const id = decodeURIComponent(mm[1]);
      if (m === "POST") {
        const body = await readJson(req);
        const masked = secrets.set(id, body);
        vergiss(id);
        engine.reload(inv);
        return json(res, 200, { ok: true, credentials: masked });
      }
      if (m === "DELETE") { secrets.remove(id); vergiss(id); return json(res, 200, { ok: true }); }
    }

    /* ---- Wartungsfenster ---- */
    if ((mm = p.match(/^\/api\/admin\/wartung(?:\/([^/]+))?$/)) && schreibend) {
      const id = mm[1] ? decodeURIComponent(mm[1]) : null;
      const alt = id && inv.wartung.find(w => w.id === id);
      if (id ? !alt : m !== "POST") return json(res, 404, { error: "Dieses Wartungsfenster gibt es nicht." });
      if (id && m === "DELETE") {
        commit({ ...inv, wartung: inv.wartung.filter(w => w !== alt) });
        return json(res, 200, { ok: true });
      }
      if (m !== (id ? "PUT" : "POST")) return json(res, 405, { error: "Hier nicht vorgesehen." });
      let n = 1;
      while (inv.wartung.some(w => w.id === `w${n}`)) n++;
      const w = normalizeWartung({ ...alt, ...await readJson(req), id: id || `w${n}` });
      const grund = pruefeWartung(w, inv, Inv.TYPES);
      if (grund) return json(res, 400, { error: grund });
      const zeit = zeitraum(w);
      if (!zeit.laeuft && !zeit.naechstes) return json(res, 400, { error: "Dieses Fenster liegt schon ganz in der Vergangenheit." });
      commit({ ...inv, wartung: alt ? inv.wartung.map(x => (x === alt ? w : x)) : [...inv.wartung, w] });
      return json(res, alt ? 200 : 201, { ok: true, item: w });
    }

    /* ---- Benachrichtigung ---- */
    if (p === "/api/admin/alarm" && m === "GET")
      return json(res, 200, { einstellung: alarm.einstellung(), stand: alarm.info() });
    if (p === "/api/admin/alarm" && m === "PUT") {
      const r = alarm.setze(await readJson(req));
      engine.announce();
      return json(res, 200, { ok: true, ...r });
    }
    if (p === "/api/admin/alarm/test" && m === "POST") return json(res, 200, await alarm.teste(await readJson(req)));

    if (p === "/api/admin/test" && m === "POST") {
      const body = await readJson(req);
      return json(res, 200, await testTarget(body));
    }

    /* Diagnose eines bereits angelegten Systems: jeder Aufruf, den der
       Sammler macht, einzeln — samt dem, was zurückkam. Für den Fall
       „erreichbar, Rechte gesetzt, trotzdem keine Werte". */
    if (p === "/api/admin/diagnose" && m === "POST") {
      const body = await readJson(req);
      const host = inv.hosts.find(h => String(h.id) === String(body.id));
      if (!host) return json(res, 404, { error: `System „${body.id}“ ist nicht angelegt.` });
      const bericht = await diagnoseHost(host, secrets.get(host.id), inv.settings);
      /* Die Textfassung kommt mit: so lässt sich der Befund aus der
         Oberfläche heraus kopieren, ohne ihn dort nachzubauen. */
      return json(res, 200, { ...bericht, text: alsText(bericht) });
    }

    /* Frühere Stände zum Ansehen, nicht zum Einsetzen: was drinsteht,
       gehört vor die Entscheidung, nicht hinter sie. */
    if (p === "/api/admin/staende" && m === "GET") {
      return json(res, 200, {
        datei: Inv.beschreibe(invFile),
        sicherung: Inv.beschreibe(Inv.backupPath(invFile)),
        archiv: Inv.archivListe(invFile),
        verzeichnis: Inv.archivVerzeichnis(invFile),
        behalten
      });
    }

    if (p === "/api/admin/restore" && m === "POST") {
      const body = await readJson(req);
      const quelle = quellPfad(body.quelle);
      if (!quelle) return json(res, 400, { error: `Unbekannte Quelle „${body.quelle}".` });
      /* Inv.restore prüft die Quelle, bevor sie etwas ersetzt, und legt den
         bisherigen Stand als .bak ab — der Griff daneben ist damit selbst
         wieder rücknehmbar. */
      inv = Inv.restore(invFile, quelle);
      archiviere();
      engine.reload(inv);
      engine.announce();
      await engine.runOnce();
      return json(res, 200, { ok: true, quelle: path.basename(quelle), hosts: inv.hosts.length, sites: inv.sites.length, tunnels: inv.tunnels.length });
    }

    if (p === "/api/admin/reload" && m === "POST") {
      inv = Inv.load(invFile);
      engine.reload(inv);
      await engine.runOnce();
      return json(res, 200, { ok: true, hosts: inv.hosts.length });
    }

    if (p === "/api/admin/check" && m === "POST") { await engine.runOnce(); return json(res, 200, { ok: true, lastRun: engine.lastRun }); }

    json(res, 404, { error: "unbekannter Endpunkt" });
  }

  async function anmeldung(req, res, m) {
    if (!zugang) return json(res, 200, { angemeldet: true });
    const token = sitzungAus(req);
    if (m === "GET") return json(res, 200, { angemeldet: zugang.gilt(token) });
    if (m === "DELETE") {
      zugang.abmelden(token);
      res.setHeader("set-cookie", keks(req, null));
      return json(res, 200, { ok: true });
    }
    if (m !== "POST" && m !== "PUT") return json(res, 405, { error: "nicht vorgesehen" });

    const body = await readJson(req);
    const adresse = req.socket.remoteAddress || "";
    if (m === "PUT") {
      if (!zugang.gilt(token)) return json(res, 401, { error: "Dafür ist eine Anmeldung nötig.", anmeldung: true });
      if (String(body.neu || "").length < MINDESTLAENGE)
        return json(res, 400, { error: `Das neue Passwort braucht mindestens ${MINDESTLAENGE} Zeichen.` });
    }
    const warten = zugang.sperre(adresse);
    if (warten) return json(res, 429, { error: `Zu viele Fehlversuche — bitte ${warten} s warten.` });
    let neu = await zugang.anmelden(m === "PUT" ? body.alt : body.passwort, adresse);
    if (!neu) return json(res, 403, { error: "Das Passwort stimmt nicht." });
    /* Ein geändertes Passwort beendet alle Sitzungen — auch die eben
       angelegte. Wer es geändert hat, bekommt gleich eine frische. */
    if (m === "PUT") { zugang.setzeNeu(String(body.neu)); neu = zugang.neueSitzung(); }
    res.setHeader("set-cookie", keks(req, neu));
    return json(res, 200, { ok: true });
  }

  /* Verbindungstest: erst Erreichbarkeit, dann — wenn Zugangsdaten
     dabei sind — die echte API. Gespeichert wird dabei nichts. */
  async function testTarget(body) {
    /* Geprüft wird, was im Formular angehakt ist — nicht, was der Typ
       nahelegt. Sonst meldete der Test „Port 443 offen" für ein System,
       das gleich mit SSH allein überwacht wird, und die erste echte Runde
       widerspräche ihm. Eine leere Liste heißt „abgeleitet", darum
       kümmert sich normalizeHost. */
    const host = Inv.normalizeHost({
      id: body.id || "test", type: body.type || "other",
      site: body.site || (inv.sites[0]?.id), ip: body.ip, url: body.url,
      checks: Array.isArray(body.checks) ? body.checks : null
    });
    const steps = [];
    for (const c of host.checks) {
      const r = await runCheck(c, host, { ...inv.settings, timeout: 5 });
      steps.push({ kind: c.kind, port: c.port || null, ok: r.ok, detail: r.detail, ms: r.ms });
    }
    const reachable = steps.some(s => s.ok);

    let apiTest = null;
    const tester = TESTERS[host.type];
    if (tester) {
      /* Hinterlegte Zugangsdaten gehen nur an die Adresse, für die sie
         hinterlegt sind. Sonst genügte eine bekannte Kennung mit fremder
         Adresse, um sich das Geheimnis zuschicken zu lassen. */
      const eigene = hasCred(body.credentials);
      const cred = eigene ? body.credentials : secrets.get(body.id);
      if (cred && !eigene && !gleichesZiel(host, inv.hosts.find(h => String(h.id) === String(body.id))))
        apiTest = { ok: false, soft: true, detail: "Typ oder Adresse weichen vom gespeicherten Stand ab — für den Test "
          + "die Zugangsdaten bitte neu eingeben. Hinterlegte gehen nur an die gespeicherte Adresse." };
      else if (cred) apiTest = await tester(host, cred);
      else apiTest = { ok: false, detail: "Keine Zugangsdaten angegeben — nur Erreichbarkeit geprüft.", soft: true };
    }
    return {
      reachable, steps, api: apiTest,
      summary: !reachable ? "Nicht erreichbar" : apiTest?.ok ? apiTest.detail : reachable ? "Erreichbar" : "—"
    };
  }
  const gleichesZiel = (a, b) => {
    const ziel = h => { try { return new URL(h.url).origin; } catch { return h.url || null; } };
    return !!b && a.type === b.type && (a.ip || null) === (b.ip || null) && ziel(a) === ziel(b);
  };
  const hasCred = c => c && Object.values(c).some(v => v);

  /* Welche Datei zurückgeholt werden darf: die Sicherung neben dem Bestand
     oder ein Auszug aus dem Archiv — jeder andere Pfad wird abgewiesen, und
     zwar anhand des Namens, nicht anhand einer Bereinigung. Was nicht
     ausdrücklich erlaubt ist, kommt hier nicht durch. */
  function quellPfad(quelle) {
    const name = String(quelle || ".bak");
    if (name === ".bak" || name === "sicherung") return Inv.backupPath(invFile);
    if (!/^inventory-\d{4}-\d{2}-\d{2}\.yaml$/.test(name)) return null;
    return path.join(Inv.archivVerzeichnis(invFile), name);
  }

  /* ---------- Statisch ---------- */
  function serveStatic(res, p) {
    if (p === "/" || p === "") p = "/index.html";
    const file = path.join(UI, path.normalize(p).replace(/^(\.\.[/\\])+/, ""));
    if (!file.startsWith(UI)) return json(res, 403, { error: "verboten" });
    fs.readFile(file, (err, buf) => {
      if (err) return json(res, 404, { error: "nicht gefunden" });
      res.writeHead(200, { "content-type": MIME[path.extname(file)] || "application/octet-stream", "cache-control": "no-cache" });
      res.end(buf);
    });
  }

  server.engine = engine;
  server.secrets = secrets;
  server.zugang = zugang;
  server.verlauf = verlauf;
  server.alarm = alarm;
  server.getInventory = () => inv;
  server.settings = () => inv.settings;
  return server;
}

/* no-store, nicht bloß no-cache: eine Antwort ohne Angabe darf der Browser
   nach eigenem Gutdünken aufheben, und ein aufgehobener Zustand ist in
   einer Überwachung das Schlimmste, was passieren kann — er sieht aus wie
   eine Messung von jetzt. */
function json(res, code, obj) {
  const b = JSON.stringify(obj);
  res.writeHead(code, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(b),
    "cache-control": "no-store"
  });
  res.end(b);
}
function readJson(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", c => { size += c.length; if (size > 1e6) { req.destroy(); reject(new Error("Anfrage zu groß")); } chunks.push(c); });
    req.on("end", () => { try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {}); } catch { reject(new Error("Anfrage ist kein gültiges JSON")); } });
    req.on("error", reject);
  });
}
function stripEmptyChecks(h) { if (Array.isArray(h.checks) && !h.checks.length) delete h.checks; return h; }

/* ---------- Start ---------- */
if (process.argv[1] && import.meta.url === `file://${process.argv[1]}`) {
  const server = createServer();
  const s = server.settings();
  server.listen(Number(process.env.PORT) || s.listen, process.env.BIND || s.bind, () => {
    const a = server.address();
    console.log(`Leitstand hört auf http://${a.address === "0.0.0.0" ? "localhost" : a.address}:${a.port}`);
    console.log(`Oberfläche: ${UI}`);
    console.log(`Bestand: ${server.getInventory().hosts.length} Systeme, Durchlauf alle ${s.interval} s`);
    server.engine.start();
  });
  for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => { server.engine.stop(); server.close(() => process.exit(0)); });
}
