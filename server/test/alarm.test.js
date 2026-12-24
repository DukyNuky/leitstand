/* Der Wecker, geprüft gegen ein nachgebautes ntfy und einen nachgebauten
   Healthcheck. Hier ist nicht die Zustellung das Schwierige, sondern das
   Schweigen: wann *nicht* gemeldet wird, entscheidet darüber, ob das Telefon
   nach zwei Wochen stumm geschaltet ist. */

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import * as Inv from "../src/inventory.js";
import { Engine } from "../src/engine.js";
import { Alarm, formuliere } from "../src/alarm.js";
import { createServer } from "../src/server.js";
import { Zugang } from "../src/zugang.js";

const MIN = 60_000;
const warte = ms => new Promise(r => setTimeout(r, ms));
async function bis(bedingung, was, ms = 3000) {
  const ende = Date.now() + ms;
  while (!bedingung()) { if (Date.now() > ende) assert.fail("nicht eingetreten: " + was); await warte(5); }
}

/* Antwortet wie ntfy: nimmt JSON auf `/` an und gibt die Nachricht zurück.
   Mit `verhalten` lässt es sich kaputtmachen. */
async function dienst() {
  const d = { post: [], verhalten: null };
  const s = http.createServer((req, res) => {
    let b = "";
    req.on("data", x => { b += x; });
    req.on("end", () => {
      const auf = { methode: req.method, pfad: req.url, auth: req.headers.authorization || null };
      try { auf.body = JSON.parse(b); } catch { auf.body = b; }
      d.post.push(auf);
      if (d.verhalten) return d.verhalten(req, res);
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ id: "x", event: "message", topic: auf.body.topic }));
    });
  });
  await new Promise(r => s.listen(0, "127.0.0.1", r));
  d.url = `http://127.0.0.1:${s.address().port}`;
  d.titel = () => d.post.map(p => p.body.title);
  d.ende = () => { s.closeAllConnections(); s.close(); };
  return d;
}

const ordner = () => fs.mkdtempSync(path.join(os.tmpdir(), "leitstand-alarm-"));

/* Eine Engine, deren Störungen der Test selbst setzt, mit eigener Uhr. So
   lassen sich vier Stunden in Millisekunden prüfen. */
async function aufbau(cfg = {}, fristen = {}, hosts = ["a", "b", "c"]) {
  const n = await dienst(), dir = ordner();
  const uhr = { t: Date.parse("2026-11-10T10:00:00Z") };
  const datei = path.join(dir, "alarm.json"), stand = path.join(dir, "alarm-stand.json");
  fs.writeFileSync(datei, JSON.stringify({ an: true, server: n.url, thema: "probe", ...cfg }));
  const neu = () => new Alarm(datei, stand, { jetzt: () => uhr.t, fristen: { zeitlimit: 300, ...fristen } });
  const engine = new Engine(Inv.normalize({ settings: { icmp: false }, sites: [{ id: "hq", name: "HQ" }],
    hosts: hosts.map(id => ({ id, type: "other", site: "hq", ip: "127.0.0.1" })), tunnels: [], links: [] }));
  let nr = 0;
  const w = {
    n, dir, uhr, engine, datei, stand, alarm: neu(),
    stoere(id, sev = "crit", rest = {}) {
      const alt = engine.incidents.get("host:" + id);
      engine.incidents.set("host:" + id, { id: alt?.id || `INC-${++nr}`, kind: "host", host: id, site: "hq", rule: "reach",
        title: `${id} nicht erreichbar`, note: "Grund", first: new Date(uhr.t).toISOString(), ack: false, ...alt, sev, ...rest });
      if (engine.hosts.get(id)) engine.hosts.get(id).status = sev;
    },
    heile(id, status = "ok") { engine.incidents.delete("host:" + id); if (engine.hosts.get(id)) engine.hosts.get(id).status = status; },
    async lauf(minuten = 0) {
      uhr.t += minuten * MIN;
      w.alarm.abgleich(engine);
      while (w.alarm.laeuft) await w.alarm.laeuft;
    },
    neustart() { w.alarm.stop(); w.alarm = neu(); },
    ende() { w.alarm.stop(); n.ende(); fs.rmSync(dir, { recursive: true, force: true }); }
  };
  return w;
}

test("Ohne Konfiguration geht nichts nach außen", async () => {
  const dir = ordner(), echt = globalThis.fetch;
  let gerufen = 0;
  globalThis.fetch = async () => { gerufen++; throw new Error("nein"); };
  try {
    const alarm = new Alarm(path.join(dir, "alarm.json"), path.join(dir, "alarm-stand.json"), { fristen: { totmann: 20 } });
    const e = new Engine(Inv.normalize({ settings: { icmp: false, timeout: 1, fail_threshold: 1 }, sites: [{ id: "hq", name: "HQ" }],
      hosts: [{ id: "tot", type: "other", site: "hq", ip: "127.0.0.1", checks: [{ kind: "tcp", port: 1 }] }] }), { alarm });
    alarm.start(e);
    await e.runOnce(); await warte(80); alarm.stop();
    assert.equal([...e.incidents.values()].length, 1, "die Störung gibt es");
    assert.equal(gerufen, 0);
    assert.equal(alarm.info().an, false);
    assert.deepEqual(fs.readdirSync(dir), [], "und angelegt wird auch nichts");
  } finally { globalThis.fetch = echt; fs.rmSync(dir, { recursive: true, force: true }); }
});

test("Neue Störung, dann Ruhe, dann Entwarnung", async () => {
  const w = await aufbau();
  try {
    w.stoere("a");
    await w.lauf(); await w.lauf(1); await w.lauf(1);
    assert.equal(w.n.post.length, 1, "einmal melden, nicht bei jedem Durchlauf");
    const p = w.n.post[0];
    assert.deepEqual([p.methode, p.pfad, p.body.topic, p.body.priority], ["POST", "/", "probe", 5]);
    assert.equal(p.body.title, "Kritisch: a nicht erreichbar");
    assert.match(p.body.message, /^Grund\nSeit /);

    w.heile("a");
    await w.lauf();
    assert.equal(w.n.post.length, 1, "eine gute Runde ist noch keine Entwarnung");
    await w.lauf(1);
    assert.equal(w.n.titel()[1], "Wieder in Ordnung: a");
    assert.equal(w.n.post[1].body.priority, 3);
    await w.lauf(10);
    assert.equal(w.n.post.length, 2);
  } finally { w.ende(); }
});

test("Ein System, das alle paar Runden wegbricht, ist eine Störung und nicht zwanzig", async () => {
  const w = await aufbau();
  try {
    for (let i = 0; i < 20; i++) { w.stoere("a"); await w.lauf(0.25); w.heile("a"); await w.lauf(0.25); }
    assert.equal(w.n.post.length, 1);
  } finally { w.ende(); }
});

test("Unter der Mindestschwere bleibt es still, bis es schlimmer wird", async () => {
  const w = await aufbau();
  try {
    w.stoere("a", "warn"); await w.lauf(); await w.lauf(5);
    assert.equal(w.n.post.length, 0);
    w.stoere("a", "crit"); await w.lauf();
    assert.equal(w.n.titel()[0], "Kritisch: a nicht erreichbar");
    w.stoere("a", "warn", { title: "a: Teilausfall" });
    await w.lauf(); await w.lauf(2);
    assert.equal(w.n.titel()[1], "Nicht mehr kritisch: a");
    assert.match(w.n.post[1].body.message, /Es bleibt eine Warnung: a: Teilausfall/, "keine Entwarnung, wo noch etwas ist");
  } finally { w.ende(); }
});

test("Verschlechterung wird gemeldet, auch wenn die Warnung schon draußen ist", async () => {
  const w = await aufbau({ min: "warn" });
  try {
    w.stoere("a", "warn", { title: "a: langsam" }); await w.lauf();
    w.stoere("a", "crit", { title: "a nicht erreichbar" }); await w.lauf(0.25);
    assert.deepEqual(w.n.titel(), ["Warnung: a: langsam", "Jetzt kritisch: a nicht erreichbar"]);
    assert.match(w.n.post[1].body.message, /Zuvor gemeldet: a: langsam/);
  } finally { w.ende(); }
});

test("Wechselt nur die Ursache, kommt das höchstens alle zehn Minuten", async () => {
  const w = await aufbau();
  try {
    w.stoere("a"); await w.lauf();
    for (let i = 0; i < 9; i++) { w.stoere("a", "crit", { rule: i % 2 ? "reach" : "cert", title: "a: Zertifikat abgelaufen" }); await w.lauf(1); }
    assert.equal(w.n.post.length, 1);
    w.stoere("a", "crit", { rule: "cert" }); await w.lauf(1);
    assert.equal(w.n.post.length, 2);
    assert.match(w.n.post[1].body.message, /Andere Ursache als zuvor gemeldet \(a nicht erreichbar\)/);
  } finally { w.ende(); }
});

test("Wiederholt wird im Takt — nicht nach Quittieren, nicht bei „nie“", async () => {
  const w = await aufbau({ wiederholen: 60 });
  try {
    w.stoere("a"); await w.lauf(); await w.lauf(59);
    assert.equal(w.n.post.length, 1);
    await w.lauf(1);
    assert.equal(w.n.titel()[1], "Weiterhin kritisch: a nicht erreichbar");
    assert.equal(w.n.post[1].body.priority, 4);
    w.stoere("a", "crit", { ack: true }); await w.lauf(600);
    assert.equal(w.n.post.length, 2, "quittiert heißt: jemand sieht hin");
    w.heile("a"); await w.lauf(); await w.lauf(1);
    assert.equal(w.n.titel()[2], "Wieder in Ordnung: a", "die Entwarnung kommt trotzdem");
  } finally { w.ende(); }
  const nie = await aufbau({ wiederholen: 0 });
  try {
    nie.stoere("a"); await nie.lauf(); await nie.lauf(10_000);
    assert.equal(nie.n.post.length, 1);
  } finally { nie.ende(); }
});

test("Stummgeschaltet kommt nichts — danach, was dann noch ist", async () => {
  const w = await aufbau();
  try {
    const stumm = min => w.engine.stumm.set("a", new Date(Date.now() + min * MIN).toISOString());
    stumm(60); w.stoere("a"); await w.lauf(); await w.lauf(600);
    assert.equal(w.n.post.length, 0);
    w.engine.stumm.clear(); await w.lauf();
    assert.equal(w.n.titel()[0], "Kritisch: a nicht erreichbar");

    /* In der Ruhe geheilt und danach erneut ausgefallen: eine neue Störung,
       keine Fortsetzung der alten. */
    stumm(60); w.heile("a"); await w.lauf(1); await w.lauf(5);
    assert.equal(w.n.post.length, 1, "auch die Entwarnung wartet");
    w.engine.stumm.clear();
    w.stoere("a"); await w.lauf(1);
    assert.equal(w.n.titel()[1], "Kritisch: a nicht erreichbar");
  } finally { w.ende(); }
});

test("Was an einem gemeldeten Standort hängt, meldet sich nicht einzeln", async () => {
  const w = await aufbau();
  try {
    w.engine.incidents.set("site:hq:down", { id: "INC-S", kind: "site", host: "hq", site: "hq", sev: "crit", rule: "site.down",
      title: "Standort HQ nicht erreichbar", first: new Date(w.uhr.t).toISOString(), ack: false });
    for (const id of ["a", "b", "c"]) w.stoere(id, "crit", { suppressedBy: "INC-S" });
    await w.lauf(); await w.lauf(1);
    assert.deepEqual(w.n.titel(), ["Kritisch: Standort HQ nicht erreichbar"]);

    /* Der Standort ist zurück, ein System nicht. */
    w.engine.incidents.delete("site:hq:down");
    w.heile("a"); w.heile("b"); w.stoere("c", "crit", { suppressedBy: null });
    await w.lauf(); await w.lauf(2);
    assert.equal(w.n.titel()[1], "Kritisch: c nicht erreichbar");
    assert.equal(w.n.titel()[2], "Wieder erreichbar: Standort HQ");
    assert.match(w.n.post[2].body.message, /Was dort noch klemmt, wird einzeln gemeldet/);
  } finally { w.ende(); }
});

test("Ohne auswertbare Prüfung gibt es keine Entwarnung", async () => {
  const w = await aufbau();
  try {
    w.stoere("a"); await w.lauf(); w.heile("a", "idle"); await w.lauf(); await w.lauf(2);
    assert.equal(w.n.titel()[1], "Nicht mehr messbar: a");
    assert.match(w.n.post[1].body.message, /keine Entwarnung/);
  } finally { w.ende(); }
});

test("Ein entferntes System wird stillschweigend vergessen", async () => {
  const w = await aufbau();
  try {
    w.stoere("a"); await w.lauf();
    w.engine.incidents.delete("host:a");
    w.engine.inv.hosts = w.engine.inv.hosts.filter(h => h.id !== "a");
    await w.lauf(); await w.lauf(5);
    assert.equal(w.n.post.length, 1);
    assert.equal(w.alarm.info().gemeldet, 0);
  } finally { w.ende(); }
});

test("Zwanzig Störungen auf einmal sind eine Nachricht", async () => {
  const ids = Array.from({ length: 20 }, (_, i) => "s" + i), w = await aufbau({}, {}, ids);
  try {
    ids.forEach(id => w.stoere(id)); await w.lauf();
    assert.equal(w.n.post.length, 1);
    assert.equal(w.n.titel()[0], "Leitstand: 20 neue Störungen");
    const zeilen = w.n.post[0].body.message.split("\n");
    assert.equal(zeilen.length, 13);
    assert.match(zeilen[12], /und 8 weitere/);
  } finally { w.ende(); }
});

test("Eine Flut wird gestaut, nicht verworfen", async () => {
  const ids = Array.from({ length: 30 }, (_, i) => "s" + i), w = await aufbau({}, {}, ids);
  try {
    /* Alle 15 Sekunden eines mehr, siebeneinhalb Minuten lang. */
    for (const id of ids) { w.stoere(id); await w.lauf(0.25); }
    assert.ok(w.n.post.length <= 9, `${w.n.post.length} Nachrichten für 30 Störungen`);
    assert.ok(w.alarm.info().wartend > 0, "und es ist zu sehen, dass noch etwas aussteht");
    await w.lauf(2);
    assert.equal(w.alarm.info().wartend, 0);
    assert.equal(w.alarm.info().gemeldet, 30);
  } finally { w.ende(); }
});

test("Ein Neustart meldet nichts ein zweites Mal — und vergisst nichts", async () => {
  const w = await aufbau();
  try {
    w.stoere("a"); await w.lauf();
    w.neustart(); await w.lauf(1);
    assert.equal(w.n.post.length, 1);
    /* In der Zwischenzeit geheilt: die Entwarnung steht noch aus. */
    w.neustart(); w.heile("a"); await w.lauf(1); await w.lauf(1);
    assert.equal(w.n.titel()[1], "Wieder in Ordnung: a");
    assert.equal(fs.statSync(w.stand).mode & 0o777, 0o600);
  } finally { w.ende(); }
});

test("Direkt nach dem Neustart ist „noch nicht geprüft“ keine Entwarnung", async () => {
  const w = await aufbau();
  try {
    w.stoere("a"); await w.lauf();
    w.neustart(); w.heile("a", "unknown"); await w.lauf(1); await w.lauf(5);
    assert.equal(w.n.post.length, 1);
  } finally { w.ende(); }
});

test("Kommt eine Meldung nicht an, wird sie nachgeholt — und der Fehler ist zu sehen", async () => {
  const w = await aufbau();
  const echt = console.error, zeilen = [];
  console.error = (...a) => zeilen.push(a.join(" "));
  try {
    w.n.verhalten = (q, r) => { r.statusCode = 503; r.end(); };
    w.stoere("a"); await w.lauf();
    assert.match(w.alarm.info().fehler.text, /503/);
    assert.equal(w.alarm.info().wartend, 1);
    await w.lauf(0.1);
    assert.equal(w.n.post.length, 1, "nicht sofort wieder");
    await w.lauf(0.25);
    assert.equal(w.n.post.length, 2);
    w.n.verhalten = null; await w.lauf(1);
    assert.equal(w.n.titel()[2], "Kritisch: a nicht erreichbar");
    assert.equal(w.alarm.info().fehler, null);
    assert.equal(zeilen.length, 1, "eine Zeile je Ursache");
  } finally { console.error = echt; w.ende(); }
});

test("Ein stummer, umleitender oder falscher Empfänger gilt nicht als zugestellt", async () => {
  const w = await aufbau({ token: "tk_geheim" }), fremd = await dienst(), echt = console.error;
  console.error = () => {};
  try {
    w.stoere("a");
    const versuch = async () => { await w.lauf(6); return w.alarm.info().fehler?.text; };
    w.n.verhalten = (q, r) => { r.statusCode = 200; r.end("<html>Willkommen</html>"); };
    assert.match(await versuch(), /kein ntfy/);
    w.n.verhalten = (q, r) => { r.statusCode = 307; r.setHeader("location", fremd.url); r.end(); };
    assert.match(await versuch(), /leitet weiter/);
    assert.equal(fremd.post.length, 0, "das Token folgt keiner Umleitung");
    w.n.verhalten = (q, r) => { r.statusCode = 403; r.end("tk_geheim"); };
    assert.match(await versuch(), /Abgelehnt \(403\)/);
    w.n.verhalten = () => {};
    assert.match(await versuch(), /Keine Antwort nach 0\.3 s/);
    assert.ok(!JSON.stringify(w.alarm.info()).includes("tk_geheim"));
  } finally { console.error = echt; fremd.ende(); w.ende(); }
});

test("Ein hängender Push-Dienst hält die Überwachung nicht auf", async () => {
  const n = await dienst(), dir = ordner();
  n.verhalten = () => {};
  const datei = path.join(dir, "alarm.json");
  fs.writeFileSync(datei, JSON.stringify({ an: true, server: n.url, thema: "probe" }));
  const alarm = new Alarm(datei, path.join(dir, "stand.json"), { fristen: { zeitlimit: 1500 } });
  const e = new Engine(Inv.normalize({ settings: { icmp: false, timeout: 1, fail_threshold: 1 }, sites: [{ id: "hq", name: "HQ" }],
    hosts: [{ id: "tot", type: "other", site: "hq", ip: "127.0.0.1", checks: [{ kind: "tcp", port: 1 }] }] }), { alarm });
  const echt = console.error; console.error = () => {};
  try {
    const t0 = Date.now();
    await e.runOnce(); await e.runOnce();
    assert.ok(Date.now() - t0 < 1000, `zwei Durchläufe in ${Date.now() - t0} ms`);
    await bis(() => n.post.length === 1, "der Versuch ist hinausgegangen");
    await alarm.laeuft;
    assert.match(alarm.info().fehler.text, /Keine Antwort/);
  } finally { console.error = echt; alarm.stop(); n.ende(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test("Auch ein Fehler im Wecker selbst bricht den Durchlauf nicht ab", async () => {
  const echt = console.error; console.error = () => {};
  try {
    const alarm = new Alarm("/gibt/es/nicht/alarm.json", "/gibt/es/nicht/stand.json");
    alarm.cfg = null;
    const e = new Engine(Inv.normalize({ settings: { icmp: false }, sites: [{ id: "hq", name: "HQ" }], hosts: [] }), { alarm });
    await e.runOnce();
    assert.ok(e.lastRun);
  } finally { console.error = echt; }
});

test("Einschalten bei offenen Störungen gibt einen Überblick, Ausschalten vergisst", async () => {
  const w = await aufbau({ an: false });
  try {
    w.stoere("a"); w.stoere("b"); await w.lauf();
    assert.equal(w.n.post.length, 0);
    w.alarm.setze({ an: true }); await w.lauf(1);
    assert.deepEqual(w.n.titel(), ["Leitstand: 2 neue Störungen"]);
    w.alarm.setze({ an: false }); w.heile("a"); await w.lauf(1); await w.lauf(5);
    assert.equal(w.n.post.length, 1);
    assert.equal(w.alarm.info().gemeldet, 0);
  } finally { w.ende(); }
});

/* ---------- Totmannschalter ---------- */

test("Der Totmannschalter meldet sich im Minutentakt, solange geprüft wird", async () => {
  const n = await dienst(), w = await aufbau({ an: false, totmann: true, totmann_url: n.url + "/ping/abc" });
  n.verhalten = (q, r) => r.end("OK");
  try {
    const lauf = async min => { w.engine.lastRun = new Date(w.uhr.t + min * MIN).toISOString(); await w.lauf(min); await w.alarm.tot.laeuft; };
    await lauf(0); await lauf(0.25); await lauf(0.25);
    assert.equal(n.post.length, 1, "minütlich, nicht je Durchlauf");
    assert.deepEqual([n.post[0].methode, n.post[0].pfad], ["GET", "/ping/abc"]);
    await lauf(0.5);
    assert.equal(n.post.length, 2);
    assert.equal(w.n.post.length, 0, "ntfy ist davon unabhängig und aus");
    assert.ok(w.alarm.info().totmann.zuletzt);
  } finally { n.ende(); w.ende(); }
});

test("Steht der Prüflauf, schweigt der Totmannschalter — genau das ist sein Zweck", async () => {
  const n = await dienst(), w = await aufbau({ an: false, totmann: true, totmann_url: n.url }, { totmann: 20 });
  n.verhalten = (q, r) => r.end("OK");
  try {
    w.alarm.start(w.engine);
    await warte(60);
    assert.equal(n.post.length, 0, "vor dem ersten Durchlauf gibt es nichts zu bezeugen");
    w.engine.lastRun = new Date(w.uhr.t).toISOString();
    await bis(() => n.post.length === 1, "erster Ruf aus der eigenen Uhr, ohne Durchlauf");
    w.uhr.t += 10 * MIN; await warte(80);
    assert.equal(n.post.length, 1);
    assert.equal(w.alarm.info().totmann.ausgesetzt, true, "und das ist zu sehen");
  } finally { n.ende(); w.ende(); }
});

test("Ein gescheiterter Totmann-Aufruf ist zu sehen, ohne die Adresse zu verraten", async () => {
  const n = await dienst(), w = await aufbau({ an: false, totmann: true, totmann_url: n.url + "/ping/geheime-kennung" });
  const echt = console.error, zeilen = []; console.error = (...a) => zeilen.push(a.join(" "));
  n.verhalten = (q, r) => { r.statusCode = 404; r.end(); };
  try {
    w.engine.lastRun = new Date(w.uhr.t).toISOString();
    await w.lauf(); await w.alarm.tot.laeuft;
    assert.match(w.alarm.info().totmann.fehler.text, /404/);
    assert.ok(!(JSON.stringify(w.alarm.info()) + zeilen.join()).includes("geheime-kennung"));
  } finally { console.error = echt; n.ende(); w.ende(); }
});

/* ---------- Einstellungen ---------- */

test("Unbrauchbare Einstellungen werden abgelehnt, mit Grund", async () => {
  const w = await aufbau();
  try {
    for (const [body, grund] of [
      [{ server: "" }, /fehlt der ntfy-Server/], [{ server: "ntfy.example.org" }, /vollständige Adresse/],
      [{ server: "file:///etc/passwd" }, /https/], [{ server: "https://a:b@ntfy.example.org" }, /keine Zugangsdaten/],
      [{ server: "https://ntfy.example.org/thema" }, /eigenes Feld/], [{ thema: "" }, /fehlt das Thema/],
      [{ thema: "mein thema" }, /Umlaute/], [{ token: "a\nb: c" }, /Zeichen/], [{ min: "alles" }, /Mindestschwere/],
      [{ wiederholen: 1 }, /Wiederholtakt/], [{ wiederholen: "x" }, /Wiederholtakt/],
      [{ totmann: true }, /Adresse des Healthchecks/], [{ totmann_url: "ftp://x/" }, /https/]
    ]) assert.throws(() => w.alarm.setze(body), grund, JSON.stringify(body));
    assert.equal(w.alarm.cfg.thema, "probe", "der alte Stand gilt weiter");
  } finally { w.ende(); }
});

test("Eine kaputte Einstellungsdatei hält den Dienst nicht auf — sagt es aber", () => {
  const dir = ordner(), echt = console.error; console.error = () => {};
  try {
    const datei = path.join(dir, "alarm.json");
    for (const inhalt of ["{kaputt", '{"an":true,"server":"unsinn","thema":"x"}', "null"]) {
      fs.writeFileSync(datei, inhalt);
      const a = new Alarm(datei, path.join(dir, "stand.json"));
      assert.equal(a.info().an, false, inhalt);
      if (inhalt !== "null") assert.ok(a.info().defekt, inhalt);
    }
  } finally { console.error = echt; fs.rmSync(dir, { recursive: true, force: true }); }
});

test("Der Wortlaut mehrerer Meldungen nennt zuerst das Neue", () => {
  const inc = (title, sev) => ({ title, sev, first: "2026-11-10T10:00:00Z" });
  const e = { name: "x", titel: "x weg", seit: "2026-11-10T09:00:00Z", okSeit: Date.parse("2026-11-10T10:00:00Z") };
  const m = formuliere([
    { art: "entwarnung", key: "host:x", e, status: "ok" },
    { art: "erinnerung", key: "host:y", e, inc: inc("y weg", "crit") },
    { art: "neu", key: "host:w", inc: inc("w lahm", "warn") }, { art: "neu", key: "host:z", inc: inc("z weg", "crit") }
  ]);
  assert.equal(m.title, "Leitstand: 2 neue Störungen, 1 weiter offen, 1 Entwarnung");
  assert.deepEqual(m.message.split("\n"), ["• Kritisch: z weg", "• Warnung: w lahm", "• Weiterhin kritisch: y weg", "• Wieder in Ordnung: x"]);
  assert.equal(m.priority, 5);
});

/* ---------- Über die Schnittstelle, mit Anmeldung ---------- */

async function laufenderDienst(dateien = {}) {
  const dir = ordner(), inv = path.join(dir, "inventory.yaml");
  fs.writeFileSync(inv, "settings: { interval: 3600, timeout: 1, icmp: false }\nsites: [{ id: hq, name: HQ }]\nhosts: []\ntunnels: []\nlinks: []\n");
  for (const [n, t] of Object.entries(dateien)) fs.writeFileSync(path.join(dir, n), t);
  new Zugang(path.join(dir, "zugang.json"), { melde() {} }).setzeNeu("ein-langes-passwort");
  const srv = createServer({ inventory: inv });
  await new Promise(r => srv.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  let keks = null;
  const ruf = async (m, p, body) => {
    const r = await fetch(base + p, { method: m, body: body && JSON.stringify(body),
      headers: { ...(body ? { "content-type": "application/json" } : {}), ...(keks ? { cookie: keks } : {}) } });
    keks = r.headers.get("set-cookie")?.split(";")[0] || keks;
    const text = await r.text();
    return { status: r.status, text, body: JSON.parse(text) };
  };
  return { dir, srv, ruf, anmelden: () => ruf("POST", "/api/anmeldung", { passwort: "ein-langes-passwort" }),
    ende() { srv.engine.stop(); srv.closeAllConnections(); srv.close(); fs.rmSync(dir, { recursive: true, force: true }); } };
}

test("Einstellen und Testen nur mit Anmeldung, und das Token bleibt im Dienst", async () => {
  const n = await dienst(), d = await laufenderDienst();
  const echt = console.error, zeilen = []; console.error = (...a) => zeilen.push(a.join(" "));
  try {
    for (const [m, p] of [["GET", "/api/admin/alarm"], ["PUT", "/api/admin/alarm"], ["POST", "/api/admin/alarm/test"]])
      assert.equal((await d.ruf(m, p, m === "GET" ? undefined : {})).status, 401, `${m} ${p}`);
    await d.anmelden();
    const werk = (await d.ruf("GET", "/api/admin/alarm")).body;
    assert.deepEqual([werk.einstellung.an, werk.einstellung.totmann, werk.einstellung.token], [false, false, null]);

    const TOKEN = "tk_streng_geheim_123";
    const gesetzt = await d.ruf("PUT", "/api/admin/alarm", { an: true, server: n.url, thema: "mein-geheimes-thema", token: TOKEN });
    assert.equal(gesetzt.status, 200);
    assert.equal(fs.statSync(path.join(d.dir, "alarm.json")).mode & 0o777, 0o600);
    assert.ok(!fs.readFileSync(path.join(d.dir, "inventory.yaml"), "utf8").includes("thema"));

    const t = await d.ruf("POST", "/api/admin/alarm/test", { kanal: "ntfy", token: "" });
    assert.equal(t.body.ok, true, t.text);
    assert.equal(n.post[0].auth, `Bearer ${TOKEN}`, "der Kanal bekommt es");
    n.verhalten = (q, r) => { r.statusCode = 401; r.end(TOKEN); };
    const schlecht = await d.ruf("POST", "/api/admin/alarm/test", {});
    assert.equal(schlecht.body.ok, false);

    const lesen = await d.ruf("GET", "/api/admin/alarm"), state = await d.ruf("GET", "/api/state");
    assert.ok(state.body.meta.runtime.alarm.an);
    for (const x of [gesetzt, t, schlecht, lesen, state]) assert.ok(!x.text.includes(TOKEN));
    assert.ok(!zeilen.join().includes(TOKEN));
    assert.ok(!state.text.includes("mein-geheimes-thema") && !state.text.includes(n.url), "den Zustand liest jeder");

    assert.equal((await d.ruf("PUT", "/api/admin/alarm", { thema: "a b" })).status, 400);
  } finally { console.error = echt; n.ende(); d.ende(); }
});

/* Derselbe Fehler war bei /api/admin/test schon einmal da: Adresse ändern,
   testen, und der Schlüssel kommt frei Haus. */
test("Das hinterlegte Token geht an keinen anderen Server — weder beim Test noch nach dem Speichern", async () => {
  const n = await dienst(), fremd = await dienst(), d = await laufenderDienst();
  try {
    await d.anmelden();
    await d.ruf("PUT", "/api/admin/alarm", { an: true, server: n.url, thema: "t", token: "tk_geheim" });

    const test = await d.ruf("POST", "/api/admin/alarm/test", { server: fremd.url });
    assert.equal(test.body.ok, true);
    assert.match(test.body.hinweis, /geht nur an den/);
    await d.ruf("POST", "/api/admin/alarm/test", { kanal: "totmann", totmann_url: fremd.url });
    assert.deepEqual(fremd.post.map(p => p.auth), [null, null]);

    const r = await d.ruf("PUT", "/api/admin/alarm", { server: fremd.url });
    assert.equal(r.body.einstellung.token, null);
    assert.match(r.body.hinweis, /bitte eingeben/);
    await d.ruf("PUT", "/api/admin/alarm", { server: n.url });
    assert.equal((await d.ruf("GET", "/api/admin/alarm")).body.einstellung.token, null, "auch der Umweg hin und zurück bringt es nicht wieder");

    await d.ruf("PUT", "/api/admin/alarm", { token: "neu_123456" });
    await d.ruf("PUT", "/api/admin/alarm", { token: "" });
    assert.ok((await d.ruf("GET", "/api/admin/alarm")).body.einstellung.token, "leer heißt unverändert");
    await d.ruf("PUT", "/api/admin/alarm", { token: null });
    assert.equal((await d.ruf("GET", "/api/admin/alarm")).body.einstellung.token, null);
  } finally { n.ende(); fremd.ende(); d.ende(); }
});

/* ---------- Über echte Ports: vom Ausfall bis aufs Telefon ---------- */

test("Von einem echten Port bis zur Meldung und zurück", async () => {
  const ziel = net.createServer(c => c.end());
  await new Promise(r => ziel.listen(0, "127.0.0.1", r));
  const { port } = ziel.address(), w = await aufbau({}, { stabil: 0 });
  try {
    const e = new Engine(Inv.normalize({ settings: { icmp: false, timeout: 1, fail_threshold: 2 }, sites: [{ id: "hq", name: "HQ" }],
      hosts: [{ id: "srv", name: "Mein Server", type: "other", site: "hq", ip: "127.0.0.1", checks: [{ kind: "tcp", port }] }] }), { alarm: w.alarm });
    const lauf = async () => { await e.runOnce(); await w.alarm.laeuft; };
    await lauf();
    await new Promise(r => ziel.close(r));
    await lauf();
    assert.equal(w.n.post.length, 0, "ein Aussetzer weckt niemanden");
    await lauf();
    assert.equal(w.n.post.length, 1);
    assert.equal(w.n.titel()[0], "Kritisch: Mein Server nicht erreichbar");
    await new Promise(r => ziel.listen(port, "127.0.0.1", r));
    await lauf(); await lauf();
    assert.equal(w.n.titel()[1], "Wieder in Ordnung: Mein Server");
  } finally { ziel.close(); w.ende(); }
});
