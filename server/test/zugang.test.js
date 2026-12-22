/* Wer darf ändern — geprüft gegen den laufenden Dienst, mit eingeschalteter
   Anmeldung und einem Empfänger, der mitschreibt, was bei ihm ankommt. */

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createServer } from "../src/server.js";
import { Zugang } from "../src/zugang.js";

const PASSWORT = "ein-langes-passwort";
let dir, srv, base, fremd, fremdUrl, empfangen = [];

before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "leitstand-zugang-"));
  fremd = http.createServer((req, res) => {
    empfangen.push(req.headers.authorization || null);
    res.setHeader("content-type", "application/json");
    res.end('{"data":[]}');
  });
  await new Promise(r => fremd.listen(0, "127.0.0.1", r));
  fremdUrl = `http://127.0.0.1:${fremd.address().port}`;
  fs.writeFileSync(path.join(dir, "inventory.yaml"), `
settings: { interval: 3600, timeout: 1, icmp: false }
sites: [{ id: hq, name: HQ }]
hosts: [{ id: pve1, type: pve, site: hq, url: "http://127.0.0.1:9" }]
tunnels: []
links: []
`);
  fs.writeFileSync(path.join(dir, "secrets.json"), JSON.stringify({ pve1: { tokenId: "a@pam!b", secret: "GEHEIM" } }));
  new Zugang(path.join(dir, "zugang.json"), { melde() {} }).setzeNeu(PASSWORT);
  srv = createServer({ inventory: path.join(dir, "inventory.yaml") });
  await new Promise(r => srv.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${srv.address().port}`;
});
after(() => { srv.engine.stop(); srv.close(); fremd.close(); fs.rmSync(dir, { recursive: true, force: true }); });

const ruf = async (method, pfad, body, headers = {}) => {
  const res = await fetch(base + pfad, {
    method, headers: { ...(body !== undefined ? { "content-type": "application/json" } : {}), ...headers },
    body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body)
  });
  return { status: res.status, keks: res.headers.get("set-cookie"), body: await res.json() };
};
const anmelden = async (passwort = PASSWORT) => (await ruf("POST", "/api/anmeldung", { passwort })).keks?.split(";")[0];

test("Ansehen geht ohne Anmeldung, Ändern und die Verwaltung nicht", async () => {
  for (const p of ["/api/state", "/api/version", "/api/verlauf/pve1", "/api/anmeldung"])
    assert.equal((await ruf("GET", p)).status, 200, p);
  for (const [m, p] of [["GET", "/api/admin/inventory"], ["GET", "/api/admin/staende"], ["POST", "/api/admin/test"],
    ["PUT", "/api/admin/settings"], ["DELETE", "/api/admin/hosts/pve1"], ["POST", "/api/admin/credentials/pve1"],
    ["POST", "/api/admin/check"], ["POST", "/api/incidents/INC-1/ack"], ["POST", "/api/hosts/pve1/silence"]]) {
    const r = await ruf(m, p, m === "GET" || m === "DELETE" ? undefined : {});
    assert.equal(r.status, 401, `${m} ${p}`);
    assert.equal(r.body.anmeldung, true);
  }
});

test("Mit Sitzung geht es, nach dem Abmelden nicht mehr", async () => {
  const cookie = await anmelden();
  assert.equal((await ruf("GET", "/api/admin/inventory", undefined, { cookie })).status, 200);
  await ruf("DELETE", "/api/anmeldung", undefined, { cookie });
  assert.equal((await ruf("GET", "/api/admin/inventory", undefined, { cookie })).status, 401);
});

test("Der Sitzungskeks ist für Skripte und fremde Seiten unerreichbar", async () => {
  const offen = await ruf("POST", "/api/anmeldung", { passwort: PASSWORT });
  assert.match(offen.keks, /HttpOnly; SameSite=Strict/);
  assert.ok(!/Secure/.test(offen.keks), "über http im LAN käme er sonst nie zurück");
  const tls = await ruf("POST", "/api/anmeldung", { passwort: PASSWORT }, { "x-forwarded-proto": "https" });
  assert.match(tls.keks, /Secure/);
});

/* Der Weg, auf dem ein Token abfließen konnte: bekannte Kennung, fremde Adresse. */
test("Hinterlegte Zugangsdaten gehen beim Test nicht an eine andere Adresse", async () => {
  const cookie = await anmelden();
  empfangen = [];
  const r = await ruf("POST", "/api/admin/test", { id: "pve1", type: "pve", site: "hq", url: fremdUrl }, { cookie });
  assert.equal(r.status, 200);
  assert.match(r.body.api.detail, /neu eingeben/);
  assert.ok(!empfangen.some(Boolean), "beim fremden Ziel kam kein Geheimnis an");

  await ruf("POST", "/api/admin/test", { id: "pve1", type: "pve", site: "hq", url: fremdUrl, credentials: { tokenId: "x@pam!y", secret: "NEU" } }, { cookie });
  assert.ok(empfangen.some(a => a?.includes("NEU")), "ausdrücklich eingegebene schon");
  assert.ok(!empfangen.some(a => a?.includes("GEHEIM")));
});

test("Von einer fremden Seite kommt nichts durch, auch nicht mit Sitzung", async () => {
  const cookie = await anmelden();
  const eigen = new URL(base).host;
  const geht = h => ruf("POST", "/api/admin/check", {}, { cookie, ...h }).then(r => r.status);
  assert.equal(await geht({ origin: "https://evil.example" }), 403);
  assert.equal(await geht({ origin: "null" }), 403);
  assert.equal(await geht({ origin: `http://${eigen}` }), 200);
  assert.equal(await geht({ origin: "https://leitstand.example", "x-forwarded-host": "leitstand.example" }), 200, "hinter einem Proxy");
  assert.equal((await ruf("POST", "/api/admin/check", "{}", { cookie, "content-type": "text/plain" })).status, 415);
});

test("Ein geändertes Passwort beendet alle anderen Sitzungen", async () => {
  const alt = await anmelden(), ich = await anmelden();
  assert.equal((await ruf("PUT", "/api/anmeldung", { alt: PASSWORT, neu: "kurz" }, { cookie: ich })).status, 400);
  assert.equal((await ruf("PUT", "/api/anmeldung", { alt: "falsch", neu: "zehn-zeichen-plus" }, { cookie: ich })).status, 403);
  const r = await ruf("PUT", "/api/anmeldung", { alt: PASSWORT, neu: "zehn-zeichen-plus" }, { cookie: ich });
  assert.equal(r.status, 200);
  assert.equal((await ruf("GET", "/api/admin/inventory", undefined, { cookie: alt })).status, 401);
  assert.equal((await ruf("GET", "/api/admin/inventory", undefined, { cookie: r.keks.split(";")[0] })).status, 200);
  srv.zugang.setzeNeu(PASSWORT);
});

test("Ein von außen neu gesetztes Passwort gilt ohne Neustart", async () => {
  const aus = execFileSync(process.execPath, [fileURLToPath(new URL("../src/cli.js", import.meta.url)), "passwort"],
    { env: { ...process.env, LEITSTAND_INVENTORY: path.join(dir, "inventory.yaml") }, encoding: "utf8" });
  const neu = aus.match(/Verwaltung: (\S+)/)[1];
  assert.equal(await anmelden(), undefined, "das alte nicht mehr");
  assert.ok(await anmelden(neu));
  srv.zugang.setzeNeu(PASSWORT);
});

test("Nach mehreren Fehlversuchen heißt es warten — auch mit dem richtigen Passwort", async () => {
  await anmelden();
  for (let i = 0; i < 5; i++) assert.equal((await ruf("POST", "/api/anmeldung", { passwort: "falsch" })).status, 403);
  const r = await ruf("POST", "/api/anmeldung", { passwort: PASSWORT });
  assert.equal(r.status, 429);
  srv.zugang.versuche.clear();
});

test("Beim ersten Start entsteht ein Passwort, das nur im Protokoll steht", () => {
  const datei = path.join(dir, "erst.json"), zeilen = [];
  const z = new Zugang(datei, { melde: t => zeilen.push(t) });
  const wort = zeilen.join("").match(/Passwort: (\S+)/)[1];
  assert.ok(wort.length >= 16);
  assert.ok(!fs.readFileSync(datei, "utf8").includes(wort));
  assert.equal(fs.statSync(datei).mode & 0o777, 0o600);
  const token = z.neueSitzung();
  assert.ok(!fs.readFileSync(datei, "utf8").includes(token), "auch die Sitzung steht nur als Prüfsumme da");
  new Zugang(datei, { melde: t => zeilen.push(t) });
  assert.equal(zeilen.length, 1, "beim zweiten Start nicht noch einmal");
  assert.ok(new Zugang(datei).gilt(token), "die Sitzung übersteht den Neustart");
});
