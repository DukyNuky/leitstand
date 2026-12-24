/* Ein Volume, wie es vor Alarmierung und Wartungsfenstern aussah, muss ohne
   Handarbeit weiterlaufen: derselbe Bestand, dieselben Zugangsdaten,
   dieselben offenen Störungen — und nichts, was plötzlich von selbst
   nach außen spricht. */

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createServer } from "../src/server.js";

const BESTAND = `# von Hand angelegt
settings:
  interval: 3600
  timeout: 1
  fail_threshold: 1
  icmp: false
sites:
  - id: hq
    name: Zuhause
    primary: true
  - id: rz
    name: Rechenzentrum
hosts:
  - id: pve-01
    type: pve
    site: hq
    ip: 127.0.0.1
    checks: [{ kind: tcp, port: 1 }]
  - id: labor
    type: other
    site: rz
    ip: 127.0.0.1
    monitor: false
tunnels:
  - id: wg-hq-rz
    a: hq
    b: rz
    probe: { ip: 127.0.0.1, port: 1 }
links:
  - group: Alles
    items: [{ name: Knoten, host: pve-01 }]
`;
const STOERUNG = { id: "INC-0041", site: "hq", host: "pve-01", kind: "host", sev: "crit", rule: "host.unreachable", fingerprint: "pve-01/host.unreachable", title: "pve-01 nicht erreichbar",
  note: "", detail: "", first: "2026-08-01T10:00:00.000Z", last: "2026-08-01T11:00:00.000Z", count: 7, ack: true, ackBy: "admin", silencedUntil: null };

test("Ein Bestand von vor diesen Funktionen läuft unverändert weiter", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "leitstand-alt-")), p = n => path.join(dir, n);
  fs.writeFileSync(p("inventory.yaml"), BESTAND);
  fs.writeFileSync(p("secrets.json"), JSON.stringify({ "pve-01": { tokenId: "a@pam!b", secret: "GEHEIM" } }), { mode: 0o600 });
  /* Ohne `stumm`: so schrieben es ältere Fassungen. */
  fs.writeFileSync(p("incidents.json"), JSON.stringify({ seq: 41, incidents: [["pve-01/host.unreachable", STOERUNG]] }));
  const echt = globalThis.fetch, nachAussen = [];
  const srv = createServer({ anmeldung: false, inventory: p("inventory.yaml") });
  await new Promise(r => srv.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  globalThis.fetch = (u, ...r) => { if (!String(u).startsWith(base)) nachAussen.push(String(u)); return echt(u, ...r); };
  try {
    await srv.engine.runOnce();
    const st = await (await fetch(base + "/api/state")).json();
    assert.deepEqual([st.hosts.length, st.sites.length, st.tunnels.length, st.links.length], [2, 2, 1, 1]);
    const inc = st.incidents.find(i => i.host === "pve-01");
    assert.deepEqual([inc.id, inc.ack, inc.count], ["INC-0041", true, 8], "die alte Störung läuft weiter, samt Quittierung");
    assert.deepEqual([st.wartung, st.hosts[0].wartung], [[], null]);
    assert.equal(st.meta.runtime.alarm.an, false);
    assert.equal(st.meta.runtime.alarm.totmann.an, false);
    assert.deepEqual(nachAussen, []);
    assert.equal(fs.readFileSync(p("inventory.yaml"), "utf8"), BESTAND, "Lesen ändert die Datei nicht");
    assert.ok(!fs.existsSync(p("alarm.json")), "und was niemand einstellt, wird nicht angelegt");

    /* Einmal über die Verwaltung speichern: es kommt nichts abhanden. */
    const r = await fetch(base + "/api/admin/hosts/pve-01", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ role: "Knoten" }) });
    assert.equal(r.status, 200);
    const danach = await (await fetch(base + "/api/admin/inventory")).json();
    assert.deepEqual([danach.hosts.length, danach.sites.length, danach.tunnels.length, danach.links.length], [2, 2, 1, 1]);
    assert.ok(danach.credentials["pve-01"].secret, "die Zugangsdaten sind noch da");
    assert.ok(!JSON.stringify(danach).includes("GEHEIM"));
  } finally { globalThis.fetch = echt; srv.engine.stop(); srv.closeAllConnections(); srv.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});
