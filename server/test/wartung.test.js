/* Wartungsfenster. Die Zeitrechnung wird mit festen Zeitpunkten in
   Europe/Berlin geprüft — die Fehler stecken in den zwei Nächten im Jahr,
   die niemand abwartet —, die Wirkung an echten Ports. */

process.env.TZ = "Europe/Berlin";

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import YAML from "yaml";
import * as Inv from "../src/inventory.js";
import { Engine } from "../src/engine.js";
import { Alarm } from "../src/alarm.js";
import { createServer } from "../src/server.js";
import { normalizeWartung, pruefeWartung, wannText, wartungFuer, zeitraum } from "../src/wartung.js";

const um = s => new Date(s).getTime();
const iso = t => (t == null ? null : new Date(t).toISOString());
const f = (w, wann) => { const z = zeitraum(normalizeWartung(w), um(wann)); return [iso(z.laeuft?.von), iso(z.laeuft?.bis), iso(z.naechstes?.von)]; };
const SONNTAGS = { tage: ["so"], zeit: "03:00", dauer: 120 };

test("Jeden Sonntag 03:00, zwei Stunden lang — Beginn eingeschlossen, Ende nicht", () => {
  /* 20.12.2026 ist ein Sonntag, 03:00 MEZ = 02:00 UTC. */
  const [von, bis, danach] = ["2026-12-20T02:00:00.000Z", "2026-12-20T04:00:00.000Z", "2026-12-27T02:00:00.000Z"];
  assert.deepEqual(f(SONNTAGS, "2026-12-20T01:59:59Z"), [null, null, von]);
  assert.deepEqual(f(SONNTAGS, "2026-12-20T02:00:00Z"), [von, bis, danach]);
  assert.deepEqual(f(SONNTAGS, "2026-12-20T03:59:59Z"), [von, bis, danach]);
  assert.deepEqual(f(SONNTAGS, "2026-12-20T04:00:00Z"), [null, null, danach]);
  assert.deepEqual(f(SONNTAGS, "2026-12-21T02:30:00Z"), [null, null, danach], "montags nicht");
});

test("Ein Fenster über Mitternacht gehört zu dem Tag, an dem es anfängt", () => {
  const w = { tage: ["sa"], zeit: "23:00", dauer: 180 };
  assert.deepEqual(f(w, "2026-12-20T00:30:00Z").slice(0, 2), ["2026-12-19T22:00:00.000Z", "2026-12-20T01:00:00.000Z"], "Sonntag 01:30");
  assert.equal(f(w, "2026-12-20T01:00:00Z")[0], null, "Sonntag 02:00 ist Schluss");
  assert.equal(f(w, "2026-12-19T00:30:00Z")[0], null, "Samstag 01:30 läuft nichts, der Freitag ist nicht dabei");
  /* Und über den Jahreswechsel, täglich. */
  assert.equal(f({ zeit: "22:00", dauer: 23 * 60 }, "2027-01-01T12:00:00Z")[0], "2026-12-31T21:00:00.000Z");
});

test("Sommerzeit: 03:00 bleibt 03:00, und zwei Stunden bleiben zwei Stunden", () => {
  /* 28.03.2027: 02:00 springt auf 03:00. */
  assert.deepEqual(f(SONNTAGS, "2027-03-28T01:30:00Z").slice(0, 2), ["2027-03-28T01:00:00.000Z", "2027-03-28T03:00:00.000Z"]);
  assert.equal(f(SONNTAGS, "2027-03-22T12:00:00Z")[2], "2027-03-28T01:00:00.000Z", "aus der Woche davor gesehen, schon in Sommerzeit");
  /* Über den Sprung hinweg: 01:30 plus zwei Stunden ist 04:30 auf der Uhr. */
  assert.deepEqual(f({ ...SONNTAGS, zeit: "01:30" }, "2027-03-28T02:00:00Z").slice(0, 2), ["2027-03-28T00:30:00.000Z", "2027-03-28T02:30:00.000Z"]);
  /* 02:30 gibt es in dieser Nacht nicht. Das Fenster fällt nicht aus. */
  assert.deepEqual(f({ ...SONNTAGS, zeit: "02:30", dauer: 60 }, "2027-03-28T01:45:00Z").slice(0, 2), ["2027-03-28T01:30:00.000Z", "2027-03-28T02:30:00.000Z"]);
});

test("Winterzeit: die doppelte Stunde zählt einmal", () => {
  /* 31.10.2027: 03:00 springt zurück auf 02:00. 02:30 kommt um 00:30 und um 01:30 UTC. */
  const w = { ...SONNTAGS, zeit: "02:30", dauer: 30 };
  assert.deepEqual(f(w, "2027-10-31T00:45:00Z").slice(0, 2), ["2027-10-31T00:30:00.000Z", "2027-10-31T01:00:00.000Z"]);
  assert.equal(f(w, "2027-10-31T01:45:00Z")[0], null);
  assert.equal(f(SONNTAGS, "2027-10-31T02:30:00Z")[0], "2027-10-31T02:00:00.000Z", "03:00 ist danach Winterzeit");
});

test("Einmalig heißt einmal, und danach ist es vorbei", () => {
  const w = { datum: "2026-12-27", zeit: "22:00", dauer: 1500 };
  assert.deepEqual(f(w, "2026-12-26T21:30:00Z"), [null, null, "2026-12-27T21:00:00.000Z"]);
  assert.equal(f(w, "2026-12-28T21:59:00Z")[1], "2026-12-28T22:00:00.000Z");
  assert.deepEqual(f(w, "2027-01-03T21:30:00Z"), [null, null, null]);
});

const BESTAND = {
  settings: { icmp: false, timeout: 1, fail_threshold: 1, warn_threshold: 1 },
  sites: [{ id: "hq", name: "HQ" }, { id: "rz", name: "RZ" }],
  hosts: [{ id: "pve1", type: "pve", site: "hq", ip: "127.0.0.1" }, { id: "nas", type: "truenas", site: "rz", ip: "127.0.0.1" }],
  tunnels: [{ id: "wg", a: "hq", b: "rz", probe: { ip: "127.0.0.1", port: 1 } }], links: []
};
/* Läuft seit einer Minute, noch eine Stunde — egal, wann der Test läuft. */
const jetztGerade = (ziel, dauer = 60) => {
  const d = new Date(Date.now() - MINUTE), z = n => String(n).padStart(2, "0");
  return { name: "Umbau", datum: `${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())}`, zeit: `${z(d.getHours())}:${z(d.getMinutes())}`, dauer, ...ziel };
};
const MINUTE = 60_000;

test("Gilt für System, Typ oder Standort — der nimmt seine Tunnel mit", () => {
  const wer = ziel => { const inv = Inv.normalize({ ...BESTAND, wartung: [jetztGerade(ziel)] });
    return ["host:pve1", "host:nas", "tunnel:wg", "site:hq", "site:rz"].filter(x => wartungFuer(inv, ...x.split(":"))); };
  assert.deepEqual(wer({ systeme: ["pve1"] }), ["host:pve1"]);
  assert.deepEqual(wer({ systeme: "wg" }), ["tunnel:wg"], "auch ein einzelner Name statt einer Liste");
  assert.deepEqual(wer({ typen: ["truenas"] }), ["host:nas"]);
  assert.deepEqual(wer({ standorte: ["rz"] }), ["host:nas", "tunnel:wg", "site:rz"]);
  const inv = Inv.normalize({ ...BESTAND, wartung: [jetztGerade({ systeme: ["pve1"] }, 60), { ...jetztGerade({ standorte: ["hq"] }, 90), name: "Länger" }] });
  assert.equal(wartungFuer(inv, "host", "pve1").name, "Länger", "überlappen sich zwei, zählt das spätere Ende");
});

test("Ein krummes Fenster hält den Dienst nicht auf — und gilt nicht", () => {
  const krumm = [{ zeit: "25:00", dauer: 60 }, { zeit: "03:00" }, { datum: "2026-02-30", zeit: "03:00", dauer: 60 }, { tage: ["xx"], zeit: "03:00", dauer: 60 },
    { zeit: "00:00", dauer: 1440 }, "unsinn", null];
  const inv = Inv.normalize({ ...BESTAND, wartung: krumm.map(w => (w && typeof w === "object" ? { ...w, systeme: ["pve1"] } : w)) });
  assert.equal(inv.wartung.length, krumm.length);
  assert.equal(new Set(inv.wartung.map(w => w.id)).size, krumm.length);
  for (const w of inv.wartung) {
    assert.ok(pruefeWartung(w, inv, Inv.TYPES), JSON.stringify(w));
    assert.deepEqual(zeitraum(w), { laeuft: null, naechstes: null });
  }
  assert.equal(wartungFuer(inv, "host", "pve1"), null);
  assert.equal(Inv.normalize({ ...BESTAND, wartung: "nein" }).wartung.length, 0);
});

test("Ohne Fenster steht in der Datei auch nichts darüber, mit Fenster überlebt es das Speichern", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "leitstand-wartung-")), datei = path.join(dir, "inventory.yaml");
  try {
    Inv.save(datei, Inv.normalize(BESTAND));
    assert.ok(!("wartung" in YAML.parse(fs.readFileSync(datei, "utf8"))));
    const w = { id: "w1", name: "Updates", tage: ["so", "mi"], zeit: "03:00", dauer: 120, systeme: ["pve1"] };
    Inv.save(datei, Inv.normalize({ ...BESTAND, wartung: [w] }));
    assert.deepEqual(Inv.load(datei).wartung, [{ ...w, tage: ["mi", "so"], standorte: [], typen: [] }]);
    assert.equal(wannText(Inv.load(datei).wartung[0]), "Mi, So um 03:00");
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

/* ---------- Wirkung ---------- */

const lausche = () => new Promise(r => { const s = net.createServer(c => c.end());
  s.listen(0, "127.0.0.1", () => r({ port: s.address().port, close: () => new Promise(x => s.close(x)) })); });
const zu = async () => { const p = await lausche(); await p.close(); return p.port; };
const system = (id, port, site = "hq") => ({ id, type: "other", site, ip: "127.0.0.1", checks: [{ kind: "tcp", port }] });

test("Im Fenster zeigt die Ampel Rot, aber es entsteht keine Störung — danach schon", async () => {
  const port = await zu();
  const inv = w => Inv.normalize({ ...BESTAND, hosts: [system("a", port)], tunnels: [], wartung: w });
  const e = new Engine(inv([jetztGerade({ systeme: ["a"] })]));
  await e.runOnce(); await e.runOnce();
  assert.equal(e.hosts.get("a").status, "crit", "gemessen wird weiter, und das Ergebnis steht da");
  assert.equal(e.incidents.size, 0);
  e.reload(inv([]));
  await e.runOnce();
  assert.equal(e.incidents.size, 1, "was nach dem Fenster anhält, ist eine Störung");
});

test("Was vor dem Fenster schon offen war, bleibt offen", async () => {
  const port = await zu();
  const inv = w => Inv.normalize({ ...BESTAND, hosts: [system("a", port)], tunnels: [], wartung: w });
  const e = new Engine(inv([]));
  await e.runOnce();
  const { id } = [...e.incidents.values()][0];
  e.reload(inv([jetztGerade({ standorte: ["hq"] })]));
  await e.runOnce();
  assert.equal([...e.incidents.values()][0].id, id);
});

test("Ein Standort in Wartung ist nicht ausgefallen, und einer, an dem nur noch eines dazukommt, auch nicht", async () => {
  const port = await zu();
  const lauf = async (ziel, n = 3) => {
    const e = new Engine(Inv.normalize({ ...BESTAND, tunnels: [], hosts: ["a", "b", "c", "d"].slice(0, n).map(id => system(id, port)),
      wartung: ziel ? [jetztGerade(ziel)] : [] }));
    await e.runOnce();
    return [...e.incidents.values()].map(i => `${i.kind}:${i.host}${i.suppressedBy ? " (mitbetroffen)" : ""}`).sort();
  };
  assert.deepEqual(await lauf(null, 2), ["host:a (mitbetroffen)", "host:b (mitbetroffen)", "site:hq"]);
  assert.deepEqual(await lauf({ standorte: ["hq"] }), []);
  assert.deepEqual(await lauf({ systeme: ["a", "b"] }), ["host:c"], "das eine, das nicht angekündigt war, meldet sich selbst");
  assert.deepEqual(await lauf({ systeme: ["a", "b"] }, 4), ["host:c (mitbetroffen)", "host:d (mitbetroffen)", "site:hq"]);
});

test("Im Fenster klingelt nichts, und danach klingelt es", async () => {
  const post = [], ntfy = http.createServer((q, r) => { let b = ""; q.on("data", x => { b += x; });
    q.on("end", () => { post.push(JSON.parse(b).title); r.end('{"event":"message"}'); }); });
  await new Promise(r => ntfy.listen(0, "127.0.0.1", r));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "leitstand-wartung-"));
  fs.writeFileSync(path.join(dir, "alarm.json"), JSON.stringify({ an: true, server: `http://127.0.0.1:${ntfy.address().port}`, thema: "t", wiederholen: 5 }));
  const uhr = { t: Date.now() };
  const alarm = new Alarm(path.join(dir, "alarm.json"), path.join(dir, "stand.json"), { jetzt: () => uhr.t });
  const port = await zu();
  const inv = w => Inv.normalize({ ...BESTAND, hosts: [system("neu", port), system("alt", port, "rz")], tunnels: [], wartung: w });
  const e = new Engine(inv([jetztGerade({ systeme: ["neu"] })]), { alarm });
  const lauf = async () => { await e.runOnce(); await alarm.laeuft; };
  try {
    await lauf();
    assert.deepEqual(post, ["Kritisch: alt nicht erreichbar"]);
    /* Auch ein schon gemeldetes schweigt im Fenster: keine Wiederholung. */
    e.reload(inv([jetztGerade({ systeme: ["neu", "alt"] })]));
    uhr.t += 10 * MINUTE; await lauf();
    assert.equal(post.length, 1);
    e.reload(inv([])); await lauf();
    assert.deepEqual(post.slice(1), ["Leitstand: 1 neue Störung, 1 weiter offen"]);
  } finally { alarm.stop(); ntfy.closeAllConnections(); ntfy.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

/* ---------- Schnittstelle ---------- */

test("Anlegen, ändern, löschen — und was gelöscht wird, verschwindet auch aus den Fenstern", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "leitstand-wartung-")), datei = path.join(dir, "inventory.yaml");
  fs.writeFileSync(datei, YAML.stringify({ ...BESTAND, settings: { ...BESTAND.settings, interval: 3600 } }));
  const srv = createServer({ anmeldung: false, inventory: datei });
  await new Promise(r => srv.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  const ruf = async (m, p, body) => { const r = await fetch(base + p, { method: m, headers: body ? { "content-type": "application/json" } : {}, body: body && JSON.stringify(body) });
    return { status: r.status, body: await r.json() }; };
  const zustand = async () => (await ruf("GET", "/api/state")).body;
  try {
    assert.deepEqual((await zustand()).wartung, []);
    const a = await ruf("POST", "/api/admin/wartung", { ...SONNTAGS, name: "Updates", systeme: ["pve1", "wg"] });
    assert.deepEqual([a.status, a.body.item.id], [201, "w1"]);
    await ruf("POST", "/api/admin/wartung", jetztGerade({ standorte: ["rz"] }));

    let st = await zustand();
    assert.equal(st.wartung[0].wann, "jeden Sonntag um 03:00");
    assert.ok(st.wartung[0].naechstes);
    assert.ok(st.wartung[1].bis);
    assert.equal(st.hosts.find(h => h.id === "nas").wartung.name, "Umbau");
    assert.equal(st.sites.find(s => s.id === "rz").wartung.name, "Umbau");
    assert.equal(st.sites.find(s => s.id === "hq").wartung, null);

    for (const [body, grund] of [[{ ...SONNTAGS }, /Wofür/], [{ ...SONNTAGS, systeme: ["weg"] }, /„weg“/], [{ ...SONNTAGS, zeit: "3 Uhr", systeme: ["pve1"] }, /Uhrzeit/],
      [{ ...SONNTAGS, dauer: 1440, systeme: ["pve1"] }, /23 Stunden/], [{ datum: "2020-01-01", zeit: "03:00", dauer: 60, systeme: ["pve1"] }, /Vergangenheit/]]) {
      const r = await ruf("POST", "/api/admin/wartung", body);
      assert.equal(r.status, 400); assert.match(r.body.error, grund);
    }
    const b = await ruf("PUT", "/api/admin/wartung/w1", { dauer: 30 });
    assert.deepEqual([b.body.item.dauer, b.body.item.tage, b.body.item.systeme], [30, ["so"], ["pve1", "wg"]]);
    assert.equal((await ruf("PUT", "/api/admin/wartung/w9", {})).status, 404);

    /* Der Standort nimmt seinen Tunnel mit, und beide verlassen die Fenster. */
    await ruf("DELETE", "/api/admin/hosts/nas"); assert.equal((await ruf("DELETE", "/api/admin/sites/rz")).status, 200);
    st = await zustand();
    assert.deepEqual(st.wartung.map(w => [w.id, w.systeme]), [["w1", ["pve1"]]]);
    assert.equal((await ruf("DELETE", "/api/admin/wartung/w1")).status, 200);
    assert.ok(!fs.readFileSync(datei, "utf8").includes("wartung"));
  } finally { srv.engine.stop(); srv.closeAllConnections(); srv.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});
