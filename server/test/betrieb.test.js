/* Was im Betrieb aufgefallen ist: Kleinigkeiten, die einzeln niemanden
   wecken und zusammen darüber entscheiden, ob man dem Werkzeug glaubt.
   Geprüft gegen echte Ports und den laufenden Dienst. */

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import * as Inv from "../src/inventory.js";
import { Engine, ausfallText } from "../src/engine.js";
import { buildState } from "../src/api.js";
import { createServer } from "../src/server.js";

const lausche = (annehmen, host = "127.0.0.1") => new Promise(r => {
  const offen = new Set();
  const s = net.createServer(c => { offen.add(c); c.on("error", () => {}); annehmen(c); });
  s.listen(0, host, () => r({ port: s.address().port,
    close: () => new Promise(x => { for (const c of offen) c.destroy(); s.close(x); }) }));
});
const offen = () => lausche(c => c.end());
/* Nimmt an und schweigt — jeder Handshake läuft in sein Zeitlimit. */
const stumm = () => lausche(() => {});
const zu = async () => { const p = await offen(); await p.close(); return p.port; };

const bestand = (hosts, settings = {}) => Inv.normalize({
  settings: { interval: 60, timeout: 1, icmp: false, ...settings },
  sites: [{ id: "hq", name: "HQ", short: "DEKO" }], hosts, tunnels: [], links: []
});

async function dienst(opts = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "leitstand-betrieb-"));
  fs.writeFileSync(path.join(dir, "inventory.yaml"),
    "settings: { interval: 3600, timeout: 1, icmp: false }\nsites: [{ id: hq, name: HQ }]\nhosts: []\ntunnels: []\nlinks: []\n");
  const srv = createServer({ anmeldung: false, inventory: path.join(dir, "inventory.yaml"), ...opts });
  await new Promise(r => srv.listen(0, "127.0.0.1", r));
  return { srv, base: `http://127.0.0.1:${srv.address().port}`,
    ende: () => { srv.engine.stop(); srv.closeAllConnections(); srv.close(); fs.rmSync(dir, { recursive: true, force: true }); } };
}

test("Der Ereignisstrom bleibt auch zwischen zwei Durchläufen in Bewegung", async () => {
  const d = await dienst({ puls: 40 });
  try {
    const ctrl = new AbortController();
    const res = await fetch(d.base + "/api/stream", { signal: ctrl.signal });
    assert.equal(res.headers.get("x-accel-buffering"), "no");
    let text = "";
    for await (const teil of res.body) {
      text += Buffer.from(teil).toString("utf8");
      if ((text.match(/^: puls$/gm) || []).length >= 2) break;
    }
    assert.match(text, /^data: \{/, "zuerst der vollständige Zustand");
    ctrl.abort();
  } finally { d.ende(); }
});

test("An jeder Prüfung steht, welche Adresse geantwortet hat", async () => {
  const p = await offen();                      /* nur auf 127.0.0.1, nicht auf 127.0.0.2 */
  try {
    const e = new Engine(bestand([
      { id: "direkt", type: "other", site: "hq", ip: "127.0.0.1", checks: [{ kind: "tcp", port: p.port }] },
      { id: "proxy", type: "other", site: "hq", ip: "127.0.0.2", url: `http://127.0.0.1:${p.port}`, checks: [{ kind: "tcp", port: p.port }] },
      { id: "weg", type: "other", site: "hq", ip: "127.0.0.2", checks: [{ kind: "tcp", port: p.port }] }
    ]));
    await e.runOnce();
    const ziel = id => buildState(e, null).hosts.find(h => h.id === id).checks[0].ziel;
    assert.equal(ziel("direkt"), "127.0.0.1");
    assert.equal(ziel("proxy"), "127.0.0.1", "der Name aus der Oberfläche, nicht die IP des Systems");
    assert.equal(ziel("weg"), null, "wo niemand antwortet, steht auch keiner");
  } finally { await p.close(); }
});

test("Ein zugemachter Port ist eine Ursache, nicht zwei", async () => {
  const p = await offen(), port = await zu();
  try {
    const e = new Engine(bestand([{ id: "ziel", type: "other", site: "hq", ip: "127.0.0.1",
      checks: [{ kind: "tcp", port: p.port }, { kind: "tcp", port }, { kind: "tls", port }] }]));
    await e.runOnce();
    assert.equal(e.hosts.get("ziel").note, `Teilausfall: tcp+tls/${port} Verbindung abgewiesen`);
  } finally { await p.close(); }
});

test("Zusammengefasst wird nur dieselbe Ursache am selben Port", () => {
  assert.equal(ausfallText([
    { kind: "tcp", port: 443, detail: "Zeitüberschreitung nach 4000 ms" },
    { kind: "tls", port: 443, detail: "TLS-Zeitüberschreitung nach 4000 ms" },
    { kind: "tcp", port: 22, detail: "Verbindung abgewiesen" },
    { kind: "tcp", port: 80, detail: "Verbindung abgewiesen" },
    { kind: "icmp", detail: "keine Antwort" }
  ]), "tcp+tls/443 Zeitüberschreitung nach 4000 ms, tcp/22 Verbindung abgewiesen, tcp/80 Verbindung abgewiesen, icmp keine Antwort");
  assert.equal(ausfallText([{ kind: "tcp", port: 443, detail: "a" }, { kind: "tls", port: 443, detail: "b" }]),
    "tcp/443 a, tls/443 b", "verschiedene Gründe bleiben getrennt");
});

test("Die Prüfungen eines Systems warten nicht aufeinander", async () => {
  const p = await Promise.all([stumm(), stumm(), stumm()]);
  try {
    const e = new Engine(bestand([{ id: "tot", type: "other", site: "hq", ip: "127.0.0.1",
      checks: p.map(x => ({ kind: "tls", port: x.port })) }]));
    const t0 = Date.now();
    await e.runOnce();
    const ms = Date.now() - t0;
    assert.ok(ms < 2500, `drei Zeitlimits zu je 1 s nebeneinander, gebraucht wurden ${ms} ms`);
    assert.deepEqual(e.hosts.get("tot").checks.map(c => c.port), p.map(x => x.port), "die Reihenfolge bleibt die der Prüfliste");
  } finally { await Promise.all(p.map(x => x.close())); }
});

test("Ein abgeleitetes Standortkürzel gibt sich zu erkennen", () => {
  const e = new Engine(Inv.normalize({ sites: [{ id: "keller", name: "Keller" }, { id: "hq", name: "HQ", short: "deko" }], hosts: [] }));
  const [a, b] = buildState(e, null).sites;
  assert.deepEqual([a.short, a.shortAbgeleitet], ["KELL", true]);
  assert.deepEqual([b.short, b.shortAbgeleitet], ["DEKO", false]);
});

/* Der Healthcheck fragt /api/version und bleibt grün, wenn der Zustand sich
   nicht bauen lässt. Genau deshalb muss es dort stehen. */
test("Lässt sich der Zustand nicht bauen, zählt /api/version mit — und der Dienst lebt weiter", async () => {
  const d = await dienst();
  const zeilen = [], echt = console.error;
  console.error = (...a) => zeilen.push(a.join(" "));
  const version = async () => (await fetch(d.base + "/api/version")).json();
  try {
    assert.deepEqual((await version()).zustand, { fehler: 0, zuletzt: null, gestoert: false });

    const incidents = d.srv.engine.incidents;
    d.srv.engine.incidents = null;              /* irgendein Fehler beim Zusammenbauen */
    for (const p of ["/api/state", "/api/stream", "/api/state"]) {
      const r = await fetch(d.base + p);
      assert.equal(r.status, 500, p);
      assert.match((await r.json()).error, /Protokoll/);
    }
    d.srv.engine.announce();                    /* der Strom baut ihn auch */
    const v = await version();
    assert.equal(v.zustand.fehler, 4);
    assert.equal(v.zustand.gestoert, true);
    assert.ok(Date.parse(v.zustand.zuletzt) > 0);
    assert.equal(zeilen.filter(z => z.includes("[zustand]")).length, 1, "eine Zeile je Ursache, nicht eine je Aufruf");

    d.srv.engine.incidents = incidents;
    assert.equal((await fetch(d.base + "/api/state")).status, 200);
    const danach = await version();
    assert.equal(danach.zustand.gestoert, false, "es geht wieder");
    assert.equal(danach.zustand.fehler, 4, "aber dass es nicht ging, bleibt stehen");
  } finally { console.error = echt; d.ende(); }
});
