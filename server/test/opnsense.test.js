/* Der OPNsense-Sammler, geprüft gegen die Feldgestalt einer echten
   OPNsense 26.1 — abgelesen aus einem Diagnosebericht aus dem Betrieb,
   nicht aus der Dokumentation, die keine Antwortschemata nennt.

   Die Eigenheiten, an denen man sich sonst schneidet, stehen hier je in
   einem eigenen Fall: Zahlen als Zeichenketten, Bindestriche statt
   Unterstriche, gemischte Listen und kumulative Zähler. */

import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { collectOpnsense, authHeader, baseUrl } from "../src/collectors/opnsense.js";

const KEY = "rCRAOZpe", SECRET = "streng-geheim";
const CRED = { key: KEY, secret: SECRET };
const GRENZE = { disk_warn: 80, disk_crit: 90, ram_warn: 85, ram_crit: 95 };

/* Antworten wie vom echten Gerät. Was ein Test verändern will, geht als
   Abweichung hinein — der Rest bleibt so, wie er wirklich aussieht. */
function opnsense(ab = {}) {
  let runde = 0;
  const srv = http.createServer((req, res) => {
    const send = (code, obj) => {
      const b = JSON.stringify(obj);
      res.writeHead(code, { "content-type": "application/json", "content-length": Buffer.byteLength(b) });
      res.end(b);
    };
    const auth = Buffer.from((req.headers.authorization || "").replace(/^Basic /, ""), "base64").toString();
    if (auth !== `${KEY}:${SECRET}`) return send(401, { message: "Authentication failed" });
    const p = new URL(req.url, "http://x").pathname;

    if (p === "/api/core/firmware/info") {
      /* Ältere Fassungen kennen den Endpunkt nicht. */
      if (ab.info === false) return send(404, { message: "not found" });
      return send(200, ab.info ?? { product: { product_version: "26.1.11_10", product_abi: "26.1" } });
    }

    if (p === "/api/core/firmware/status")
      return send(200, {
        /* Eine OPNsense ohne anstehende Aktualisierung nennt ihre Fassung
           hier gar nicht — dann muss sie anderswoher kommen. */
        ...(ab.ohneFassung ? {} : { product_version: "26.1.11_10", product_abi: "26.1" }),
        os_version: "FreeBSD 14.3-RELEASE-p16",
        needs_reboot: ab.needsReboot ?? "0", upgrade_needs_reboot: "1",
        last_check: "Wed Aug 19 19:00:15 CEST 2026",
        new_packages: ab.newPackages ?? [], upgrade_packages: ab.upgradePackages ?? [],
        reinstall_packages: [], remove_packages: [], downgrade_packages: [],
        upgrade_major_version: ab.major ?? "26.7",
        upgrade_sets: [{ name: "packages" }, { name: "base" }, { name: "kernel" }]
      });

    if (p === "/api/diagnostics/system/system_information")
      return send(200, { name: "OPNsense.serverzero.de", versions: ["OPNsense 26.1.11_10-amd64"] });

    if (p === "/api/diagnostics/system/system_resources")
      /* total als Zeichenkette, used als Zahl — genau so kommt es an. */
      return send(200, { memory: { total: "2100785152", total_frmt: "2003", used: 1215534357, arc: "436057280" } });

    if (p === "/api/diagnostics/system/system_time") {
      if (ab.zeit === false) return send(404, { message: "not found" });
      /* Genau die Felder, die eine echte 26.1 zurückgibt. */
      return send(200, ab.zeit ?? {
        uptime: "3 days, 20:56:43", datetime: "Thu Aug 20 15:43:31 CEST 2026",
        boottime: "Sun Aug 16 18:46:48 CEST 2026", config: "Thu Aug 20 14:15:35 CEST 2026",
        loadavg: "0.68, 0.41, 0.35"
      });
    }

    if (p === "/api/diagnostics/system/system_disk")
      /* Bei ZFS teilen sich viele Datensätze denselben Vorrat. */
      return send(200, { devices: ab.devices ?? [
        { device: "zroot/var/log", type: "zfs", used_pct: 4, mountpoint: "/var/log" },
        { device: "zroot/ROOT/default", type: "zfs", used_pct: 39, mountpoint: "/" },
        { device: "zroot/tmp", type: "zfs", used_pct: 4, mountpoint: "/tmp" }
      ] });

    if (p === "/api/diagnostics/interface/get_interface_statistics") {
      runde++;
      const zu = n => (ab.ruecksetzen && runde > 1 ? 0 : n + (runde - 1) * 1_500_000);
      /* Pakete wachsen mit, Fehler nur, wenn der Test es will — der
         Zuwachs an Fehlern ist die eigentliche Nachricht, der Stand nicht. */
      const pak = n => n + (runde - 1) * 1_000;
      const fehler = n => n + (ab.fehlerWachsen ? (runde - 1) * 3 : 0);
      return send(200, { statistics: {
        "[LAN] (vtnet0) / bc:24:11:e9:8c:61": { name: "vtnet0", network: "<Link#1>",
          "received-bytes": zu(81_386_215_378), "sent-bytes": zu(557_996_298_083),
          "received-packets": pak(120_000_000), "sent-packets": pak(140_000_000),
          "received-errors": 0, "send-errors": 0, "dropped-packets": 0, collisions: 0 },
        "[LAN] (vtnet0) / 192.168.0.254": { name: "vtnet0", network: "192.168.0.0/24",
          "received-bytes": 305_715_533, "sent-bytes": 0 },
        "[WAN] (vtnet1) / bc:24:11:43:3a:26": { name: "vtnet1", network: "<Link#2>",
          "received-bytes": zu(562_774_671_970), "sent-bytes": zu(78_304_533_217),
          "received-packets": pak(400_000_000), "sent-packets": pak(300_000_000),
          "received-errors": fehler(17), "send-errors": 0,
          "dropped-packets": fehler(4), collisions: 0 },
        "[Loopback] (lo0) / lo0": { name: "lo0", network: "<Link#3>",
          "received-bytes": 536_125_847, "sent-bytes": 536_125_847 }
      } });
    }

    if (p === "/api/interfaces/overview/export") {
      /* Ältere Fassungen kennen diesen Endpunkt nicht — dann fehlen
         Zustand und Beschreibung, die Zähler kommen trotzdem. */
      if (ab.uebersicht === false) return send(404, { message: "not found" });
      /* So, wie OPNsense es liefert: `addr4` ist die erste Adresse,
         `ipv4[]` trägt sie noch einmal und dazu jede weitere auf
         derselben Schnittstelle — IP-Aliase und CARP-Adressen. Am LAN
         hängt kein Gateway, am Uplink zwei Adressen und eine geteilte. */
      return send(200, ab.uebersicht ?? [
        { device: "vtnet0", identifier: "lan", description: "LAN", status: "up", enabled: true, mtu: 1500,
          link_type: "static", addr4: "10.10.0.1/24", ipv4: [{ ipaddr: "10.10.0.1/24" }], gateways: [] },
        { device: "vtnet1", identifier: "wan", description: "Uplink Glasfaser", status: "down", enabled: true,
          mtu: 1492, link_type: "dhcp", addr4: "203.0.113.17/29", addr6: "2001:db8:1::17/64",
          ipv4: [{ ipaddr: "203.0.113.17/29" },
                 { ipaddr: "203.0.113.18/29" },
                 { ipaddr: "203.0.113.19/29", vhid: "10", status: "MASTER" }],
          ipv6: [{ ipaddr: "2001:db8:1::17/64" }],
          gateways: ["WAN_GW"] }
      ]);
    }

    if (p === "/api/routes/gateway/status") {
      if (ab.gateways === false) return send(404, { message: "not found" });
      if (ab.gateways === 403) return send(403, { message: "denied" });
      /* OPNsense verpackt in `items` und schreibt Latenz und Verlust als
         Text mit Einheit. `status: "none"` heißt: steht, wird nicht
         überwacht — das ist kein Fehlen einer Auskunft. */
      return send(200, { items: ab.gateways ?? [
        { name: "WAN_GW", address: "192.0.2.1", status: "none", status_translated: "Online",
          loss: "0.0 %", delay: "8.4 ms", stddev: "1.1 ms", monitor: "1.1.1.1" },
        { name: "LTE_GW", address: "198.51.100.1", status: "none", status_translated: "Online",
          loss: "0.2 %", delay: "38.0 ms", stddev: "9.4 ms", monitor: "8.8.8.8" }
      ] });
    }

    if (p === "/api/diagnostics/firewall/pf_statistics/state") {
      if (ab.states === false) return send(404, { message: "not found" });
      /* Die Zahl liegt je nach Fassung flach oder in einem Unterobjekt. */
      return send(200, ab.states ?? { state: { "current entries": 12_450, limit: 100_000 } });
    }

    if (p === "/api/diagnostics/interface/get_vip_status") {
      if (ab.carp === false) return send(404, { message: "not found" });
      return send(200, { rows: ab.carp ?? [
        { interface: "vtnet1", vhid: "1", mode: "carp", status: "MASTER", status_txt: "MASTER" },
        { interface: "vtnet0", vhid: "2", mode: "carp", status: "MASTER", status_txt: "MASTER" }
      ] });
    }

    if (p === "/api/wireguard/service/show") {
      if (ab.wireguard === false) return send(404, { message: "not found" });
      if (ab.wireguard === 403) return send(403, { message: "denied" });
      return send(200, { total: 3, rows: [
        { if: "wg0", type: "interface", "public-key": "zQPF17", "listen-port": "51822",
          status: "up", name: "WG-Schweiz", "latest-handshake-age": null, "peer-status": "offline" },
        { if: "wg0", type: "peer", "public-key": "Aqujl", endpoint: "178.39.98.174:8909",
          "allowed-ips": "0.0.0.0/0", "transfer-rx": 1_157_470_889, "transfer-tx": 4_185_660_632,
          "persistent-keepalive": "10", name: "WG-Schweiz",
          "latest-handshake-age": 80, "latest-handshake-epoch": "2026-08-20 14:15:56" },
        { if: "wg1", type: "peer", "public-key": "Bbcd", "allowed-ips": "10.99.0.2/32",
          "transfer-rx": 0, "transfer-tx": 0, name: "laptop", "latest-handshake-age": null }
      ] });
    }
    return send(404, { message: "endpoint not found" });
  });
  return srv;
}

async function an(ab) {
  const srv = opnsense(ab);
  const url = await new Promise(r => srv.listen(0, "127.0.0.1", () => r(`http://127.0.0.1:${srv.address().port}`)));
  return { srv, host: { id: "os-zornheim", name: "os-zornheim", type: "opnsense", url } };
}

/* ---------- Zugang ---------- */
test("Die Anmeldung ist HTTP Basic aus Schlüssel und Secret", () => {
  const k = authHeader({ key: "abc", secret: "xyz" });
  assert.equal(k.Authorization, "Basic " + Buffer.from("abc:xyz").toString("base64"));
  assert.equal(authHeader({ key: "abc" }), null, "ohne Secret kein Kopf");
  assert.equal(authHeader(null), null);
});

test("Die Adresse kommt aus der url, sonst aus der IP", () => {
  assert.equal(baseUrl({ url: "https://192.168.0.254" }), "https://192.168.0.254");
  assert.equal(baseUrl({ url: "https://fw:8443/irgendwas" }), "https://fw:8443");
  assert.equal(baseUrl({ ip: "10.0.0.1" }), "https://10.0.0.1");
});

/* ---------- Fassung ---------- */
test("Fassung, Aktualisierungen und Neustart werden richtig gelesen", async () => {
  const { srv, host } = await an();
  try {
    const r = await collectOpnsense(host, CRED);
    assert.equal(r.version, "26.1.11_10");
    assert.equal(r.abi, "26.1");
    assert.equal(r.updates, 0, "keine offenen Pakete");
    assert.equal(r.majorUpgrade, "26.7", "aber eine neue Hauptfassung");
    assert.equal(r.needsReboot, false, "needs_reboot ist die Zeichenkette 0");
    assert.match(r.note, /26\.7/, "und das steht als Hinweis da");
    assert.equal(r.status, undefined, "ohne die Ampel zu drehen");
  } finally { srv.close(); }
});

/* Der Anlass ist ein Befund aus dem Betrieb: von mehreren OPNsense zeigte
   nur die eine ihre Fassung, bei der ein Update anstand. Genau verkehrt
   herum — ein gepflegtes Gerät stand mit einem Strich da. Der Grund ist,
   dass `firmware/status` `product_version` nur mitschickt, wenn es zu den
   Aktualisierungen etwas zu sagen gibt. */
test("Die Fassung steht auch dann da, wenn nichts ansteht", async () => {
  const { srv, host } = await an({ ohneFassung: true });
  try {
    const r = await collectOpnsense(host, CRED);
    assert.equal(r.version, "26.1.11_10", "aus firmware/info geholt");
    assert.equal(r.abi, "26.1");
  } finally { srv.close(); }
});

/* Und wenn selbst der Endpunkt fehlt, steht sie in der Systemauskunft —
   dort als Zeile einer Liste, aus der sie herausgeschnitten wird. */
test("Ohne firmware/info kommt die Fassung aus der Systemauskunft", async () => {
  const { srv, host } = await an({ ohneFassung: true, info: false });
  try {
    const r = await collectOpnsense(host, CRED);
    assert.equal(r.version, "26.1.11_10-amd64");
  } finally { srv.close(); }
});

test("Ein ausstehender Neustart wird gemeldet, ohne zu alarmieren", async () => {
  const { srv, host } = await an({ needsReboot: "1", major: null });
  try {
    const r = await collectOpnsense(host, CRED);
    assert.equal(r.needsReboot, true);
    assert.match(r.note, /Neustart steht aus/);
    assert.equal(r.status, undefined);
  } finally { srv.close(); }
});

test("Offene Pakete werden über alle Listen gezählt", async () => {
  const { srv, host } = await an({ newPackages: [{ name: "a" }], upgradePackages: [{ name: "b" }, { name: "c" }] });
  try {
    assert.equal((await collectOpnsense(host, CRED)).updates, 3);
  } finally { srv.close(); }
});

/* ---------- Speicher und Platte ---------- */
test("memory.total als Zeichenkette ergibt trotzdem einen Prozentwert", async () => {
  const { srv, host } = await an();
  try {
    const r = await collectOpnsense(host, CRED);
    assert.equal(r.ram, 58, "1215534357 von 2100785152");
    assert.equal(r.ramTotalMb, 2003);
    assert.equal(r.ramArcMb, 416, "der ZFS-Cache wird getrennt ausgewiesen");
  } finally { srv.close(); }
});

test("Bei ZFS zählt der Wert für / und nicht der erste Datensatz", async () => {
  const { srv, host } = await an();
  try {
    const r = await collectOpnsense(host, CRED);
    assert.equal(r.disk, 39, "die Wurzel, nicht /var/log mit 4 %");
    assert.equal(r.disks.length, 3);
  } finally { srv.close(); }
});

test("Eine volle Platte dreht die Ampel auf Rot", async () => {
  const { srv, host } = await an({ devices: [{ device: "zroot", used_pct: 94, mountpoint: "/" }] });
  try {
    const r = await collectOpnsense(host, CRED);
    assert.equal(r.status, "crit");
    assert.match(r.note, /94 %/);
  } finally { srv.close(); }
});

/* ---------- Durchsatz ---------- */
/* Die Rate hängt an der verstrichenen Zeit, und die ist auf einem
   ausgelasteten Bauknecht eine andere als hier. Deshalb wird nicht gegen
   einen festen Erwartungswert geprüft, sondern gegen die Spanne, die die
   Uhr zulässt: der Sammler misst irgendwo zwischen dem Ende des ersten
   und dem Ende des zweiten Abrufs. Was dazwischen passt, ist richtig —
   ein Fehler in der Einheit (Bytes statt Bits, kbit statt Mbit) fiele
   trotzdem sofort auf, weil er um Zehnerpotenzen danebenläge. */
test("Durchsatz gibt es erst ab dem zweiten Durchlauf", async () => {
  const { srv, host } = await an();
  try {
    const a0 = Date.now();
    const erst = await collectOpnsense(host, CRED);
    const a1 = Date.now();
    assert.equal(erst.thrIn, null, "ein einzelner Zählerstand ergibt keine Rate");
    assert.equal(erst.thrOut, null);

    await new Promise(r => setTimeout(r, 1100));
    const b0 = Date.now();
    const dann = await collectOpnsense(host, CRED);
    const b1 = Date.now();

    assert.ok(dann.thrIn > 0, "jetzt liegt eine Differenz vor");
    /* 1,5 MB je Durchlauf sind 12 Mbit, geteilt durch die verstrichene Zeit. */
    const hoechstens = 12 / ((b0 - a1) / 1000);
    const mindestens = 12 / ((b1 - a0) / 1000);
    assert.ok(dann.thrIn <= hoechstens && dann.thrIn >= mindestens,
      `Rate ${dann.thrIn} liegt außerhalb von ${mindestens.toFixed(3)}…${hoechstens.toFixed(3)} Mbit/s`);
    assert.equal(dann.thrQuelle, "WAN", "die als WAN beschriebene Schnittstelle zählt");
  } finally { srv.close(); }
});

test("Nur Zeilen auf Verbindungsebene zählen, Loopback nicht", async () => {
  const { srv, host } = await an();
  try {
    await collectOpnsense(host, CRED);
    await new Promise(r => setTimeout(r, 200));
    const r = await collectOpnsense(host, CRED);
    const namen = r.interfaces.map(i => i.name);
    assert.deepEqual(namen.sort(), ["vtnet0", "vtnet1"], "lo0 fliegt raus, IP-Zeilen ebenso");
  } finally { srv.close(); }
});

/* Ein Neustart setzt die Zähler zurück. Eine negative Differenz als
   Durchsatz zu melden, wäre schlimmer als kein Wert. */
test("Zurückgesetzte Zähler ergeben keinen Wert statt eines falschen", async () => {
  const { srv, host } = await an({ ruecksetzen: true });
  try {
    await collectOpnsense(host, CRED);
    await new Promise(r => setTimeout(r, 200));
    const r = await collectOpnsense(host, CRED);
    assert.equal(r.thrIn, null);
  } finally { srv.close(); }
});

/* ---------- WireGuard ---------- */
test("Peers werden gelesen, die Schnittstellenzeile zählt nicht mit", async () => {
  const { srv, host } = await an();
  try {
    const r = await collectOpnsense(host, CRED);
    assert.equal(r.wgPeers, 2, "zwei Peers");
    assert.equal(r.wgIfaces, 1, "eine Schnittstelle — die ist kein Peer");

    const schweiz = r.peers.find(p => p.name === "WG-Schweiz");
    assert.equal(schweiz.handshake, 80, "latest-handshake-age mit Bindestrichen");
    assert.equal(schweiz.rx, 1_157_470_889);
    assert.equal(schweiz.tx, 4_185_660_632);
    assert.equal(schweiz.endpoint, "178.39.98.174:8909");
    assert.equal(schweiz.allowed, "0.0.0.0/0");

    const laptop = r.peers.find(p => p.name === "laptop");
    assert.equal(laptop.handshake, null, "nie verbunden ist nicht null Sekunden");
    assert.equal(r.wgStill, 1);
  } finally { srv.close(); }
});

test("Fehlendes WireGuard-Plugin ist kein Fehler", async () => {
  const { srv, host } = await an({ wireguard: false });
  try {
    const r = await collectOpnsense(host, CRED);
    assert.equal(r.wgPeers, null, "unbekannt, nicht null Peers");
    assert.equal(r.peers, null);
    assert.equal(r.wgFehler, undefined, "404 heißt: nicht eingerichtet");
    assert.notEqual(r.status, "warn");
    assert.equal(r.version, "26.1.11_10", "alles andere kommt trotzdem an");
  } finally { srv.close(); }
});

test("Verweigerter WireGuard-Zugriff wird dagegen gemeldet", async () => {
  const { srv, host } = await an({ wireguard: 403 });
  try {
    const r = await collectOpnsense(host, CRED);
    assert.equal(r.wgPeers, null);
    assert.equal(r.status, "warn");
    assert.match(r.note, /403/);
  } finally { srv.close(); }
});

/* ---------- Zugang fehlt ---------- */
test("Abgelehnte Anmeldung geht als Warnung durch, nicht als Stille", async () => {
  const { srv, host } = await an();
  try {
    const r = await collectOpnsense(host, { key: KEY, secret: "falsch" });
    assert.equal(r.status, "warn");
    assert.match(r.error, /401/);
  } finally { srv.close(); }
});

test("Ohne Schlüssel wird gar nicht erst gefragt", async () => {
  const { srv, host } = await an();
  try {
    const r = await collectOpnsense(host, null);
    assert.match(r.error, /Kein API-Key/);
  } finally { srv.close(); }
});

/* ---------- Laufzeit und Last ----------
   Beides steht nicht in system_information, obwohl der Pfadname das
   nahelegt — die Vermutung hat sich am Gerät nicht bestätigt. Es kommt
   aus system_time, und zwar englisch und als Zeichenkette. */

test("Laufzeit und Last kommen aus system_time", async () => {
  const { srv, host } = await an();
  try {
    const r = await collectOpnsense(host, CRED);
    assert.equal(r.uptimeSeconds, 3 * 86400 + 20 * 3600 + 56 * 60 + 43);
    assert.equal(r.uptime, "3 T 20 h", "auf Deutsch und ohne Sekundenkleinkram");
    assert.equal(r.load, "0.68, 0.41, 0.35");
    assert.equal(r.load1, 0.68);
    assert.match(r.boot, /Aug 16/);
  } finally { srv.close(); }
});

test("Fehlt system_time, bleibt es beim Strich statt bei einer Null", async () => {
  const { srv, host } = await an({ zeit: false });
  try {
    const r = await collectOpnsense(host, CRED);
    assert.equal(r.uptime, null);
    assert.equal(r.uptimeSeconds, null);
    assert.equal(r.load, null);
    assert.equal(r.load1, null);
  } finally { srv.close(); }
});

test("Eine unbekannte Schreibweise der Laufzeit wird durchgereicht, nicht verbogen", async () => {
  const { srv, host } = await an({ zeit: { uptime: "seit vorgestern", loadavg: "" } });
  try {
    const r = await collectOpnsense(host, CRED);
    assert.equal(r.uptimeSeconds, null, "was sich nicht lesen lässt, wird nicht geraten");
    assert.equal(r.uptime, "seit vorgestern");
    assert.equal(r.load, null);
  } finally { srv.close(); }
});

test("Unter einem Tag steht die Laufzeit in Stunden", async () => {
  const { srv, host } = await an({ zeit: { uptime: "4:05:11", loadavg: "1.5, 1.2, 1.0" } });
  try {
    const r = await collectOpnsense(host, CRED);
    assert.equal(r.uptime, "4 h 5 min");
    assert.equal(r.load1, 1.5);
  } finally { srv.close(); }
});

/* Der öffentliche Schlüssel ist die Kennung, an der später die Verknüpfung
   mit einem Tunnel hängt — er muss durchkommen. */
test("Jeder Peer trägt seinen öffentlichen Schlüssel", async () => {
  const { srv, host } = await an();
  try {
    const r = await collectOpnsense(host, CRED);
    assert.equal(r.peers.find(p => p.name === "WG-Schweiz").key, "Aqujl");
    assert.equal(r.peers.find(p => p.name === "laptop").key, "Bbcd");
  } finally { srv.close(); }
});

/* ============================================================
   Schnittstellen im Einzelnen

   Bisher wurde aus den Zählern eine einzige Zahl gemacht: der Durchsatz
   der WAN-Seite. Die beantwortet „wie viel geht durch das Haus?" — nicht
   „durch welche Leitung". Dafür braucht es jede Schnittstelle einzeln,
   mit Paketen, Fehlern und Verwürfen.
   ============================================================ */

test("Je Schnittstelle kommen Rate, Pakete und Zählerstände", async () => {
  const { srv, host } = await an();
  try {
    await collectOpnsense(host, CRED);
    await new Promise(r => setTimeout(r, 300));
    const r = await collectOpnsense(host, CRED);

    const wan = r.interfaces.find(i => i.label === "WAN");
    assert.ok(wan.in > 0 && wan.out > 0, "Durchsatz in beide Richtungen");
    assert.ok(wan.inPps > 0, "Pakete je Sekunde ebenso aus der Differenz");
    assert.equal(wan.rxBytes > 0, true, "der Zählerstand selbst bleibt erhalten");
    assert.equal(wan.fehler, 17, "Fehler sind ein Stand, kein Zuwachs");
    assert.equal(wan.verworfen, 4);
    assert.equal(wan.kollisionen, 0);
  } finally { srv.close(); }
});

/* Ein Stand von 17 Fehlern kann drei Monate alt sein. Was zählt, ist der
   Zuwachs seit dem letzten Durchlauf. */
test("Neue Fehler werden vom alten Stand getrennt geführt", async () => {
  const { srv, host } = await an({ fehlerWachsen: true });
  try {
    const erst = await collectOpnsense(host, CRED);
    assert.equal(erst.interfaces.find(i => i.label === "WAN").fehlerNeu, null,
      "vor dem zweiten Durchlauf gibt es keinen Zuwachs, auch nicht null");

    await new Promise(r => setTimeout(r, 200));
    const dann = await collectOpnsense(host, CRED);
    const wan = dann.interfaces.find(i => i.label === "WAN");
    assert.equal(wan.fehlerNeu, 3);
    assert.equal(wan.verworfenNeu, 3);
    assert.match(dann.note, /WAN: 3 Fehler, 3 verworfen/, "das gehört als Notiz an das Gerät");
  } finally { srv.close(); }
});

/* Und trotzdem: eine Ampel machen sie nicht. Ein verworfenes Paket auf
   einer ausgelasteten Leitung ist normal, und eine Schwelle dafür wäre
   geraten — geratene Schwellen erzeugen Fehlalarme, und Fehlalarme
   bringen eine Überwachung um ihren Zweck. */
test("Neue Fehler drehen die Ampel nicht", async () => {
  const { srv, host } = await an({ fehlerWachsen: true });
  try {
    await collectOpnsense(host, CRED);
    await new Promise(r => setTimeout(r, 200));
    const r = await collectOpnsense(host, CRED);
    assert.equal(r.status, undefined);
  } finally { srv.close(); }
});

/* Die Zähler sagen nichts über den Link: eine tote Leitung zählt einfach
   nicht weiter, und das sieht aus wie Ruhe. */
test("Der Verbindungszustand kommt aus der Schnittstellenübersicht", async () => {
  const { srv, host } = await an();
  try {
    const r = await collectOpnsense(host, CRED);
    const wan = r.interfaces.find(i => i.label === "WAN");
    assert.equal(wan.link, "down");
    assert.equal(wan.beschreibung, "Uplink Glasfaser");
    assert.equal(wan.mtu, 1492);
    assert.equal(r.interfaces.find(i => i.label === "LAN").link, "up");
  } finally { srv.close(); }
});

test("Kennt die Fassung den Endpunkt nicht, bleibt der Zustand unbekannt statt „up“", async () => {
  const { srv, host } = await an({ uebersicht: false });
  try {
    const r = await collectOpnsense(host, CRED);
    const wan = r.interfaces.find(i => i.label === "WAN");
    assert.equal(wan.link, null, "unbekannt ist nicht „up“");
    assert.equal(wan.beschreibung, null);
    assert.ok(r.interfaces.length, "die Zähler kommen trotzdem");
  } finally { srv.close(); }
});

/* Die Übersicht kommt zwischen den Fassungen unterschiedlich verpackt. */
test("Die Übersicht wird als Liste, als rows und als Abbildung gelesen", async () => {
  const eintrag = { device: "vtnet1", description: "WAN", status: "up", mtu: 1500 };
  for (const gestalt of [[eintrag], { rows: [eintrag] }, { wan: eintrag }]) {
    const { srv, host } = await an({ uebersicht: gestalt });
    try {
      const r = await collectOpnsense(host, CRED);
      assert.equal(r.interfaces.find(i => i.name === "vtnet1").link, "up");
    } finally { srv.close(); }
  }
});

/* ---------- Schwellwerte ---------- */
test("Die Platte folgt den Grenzen aus den Einstellungen", async () => {
  const { srv, host } = await an({ devices: [{ device: "z", type: "zfs", used_pct: 84, mountpoint: "/" }] });
  try {
    const streng = await collectOpnsense(host, CRED, { disk_warn: 80, disk_crit: 90, ram_warn: 85, ram_crit: 95 });
    assert.equal(streng.status, "warn");
    assert.match(streng.note, /84 %/);
  } finally { srv.close(); }
});

test("Ein eigener Wert am Gerät hebt die Grenze nur dort", async () => {
  const { srv, host } = await an({ devices: [{ device: "z", type: "zfs", used_pct: 84, mountpoint: "/" }] });
  try {
    const r = await collectOpnsense({ ...host, schwellen: { disk_warn: 90, disk_crit: 95 } }, CRED,
      { disk_warn: 80, disk_crit: 90, ram_warn: 85, ram_crit: 95 });
    assert.equal(r.status, undefined, "84 % liegt unter 90 — kein Befund");
    assert.equal(r.schwellen.disk_warn, 90);
  } finally { srv.close(); }
});

/* ============================================================
   Gateways, Zustandstabelle und CARP

   Die drei, die bislang nur pfSense lieferte. Sie beantworten Fragen, die
   von außen niemand stellen kann: ob die Leitung *hinter* der Firewall
   trägt, ob die Zustandstabelle vollläuft, und ob dieses Gerät im
   CARP-Paar gerade trägt.
   ============================================================ */

test("Gateways kommen mit Zustand, Latenz und Verlust", async () => {
  const { srv, host } = await an();
  try {
    const r = await collectOpnsense(host, CRED, GRENZE);
    const wan = r.gateways.find(g => g.name === "WAN_GW");
    assert.equal(wan.rtt, 8.4, "„8.4 ms“ wird zur Zahl");
    assert.equal(wan.verlust, 0);
    assert.equal(wan.substatus, "Online", "der Text für Menschen bleibt erhalten");
    assert.equal(r.gateways.find(g => g.name === "LTE_GW").rtt, 38);
  } finally { srv.close(); }
});

/* „~" heißt: nichts gemessen. Als 0 gelesen meldete eine tote Strecke
   sich als verlustfrei. */
test("Ein nicht gemessener Wert wird nicht zu null Millisekunden", async () => {
  const { srv, host } = await an({ gateways: [
    { name: "LTE_GW", address: "198.51.100.1", status: "down", loss: "~", delay: "~", stddev: "~" }
  ] });
  try {
    const r = await collectOpnsense(host, CRED, GRENZE);
    assert.equal(r.gateways[0].rtt, null);
    assert.equal(r.gateways[0].verlust, null, "„~“ ist keine Messung, auch nicht null Prozent");
  } finally { srv.close(); }
});

test("Ein ausgefallenes Gateway ist rot — die Firewall antwortet dabei tadellos", async () => {
  const { srv, host } = await an({ gateways: [
    { name: "WAN_GW", address: "192.0.2.1", status: "none", loss: "0.0 %", delay: "8 ms" },
    { name: "LTE_GW", address: "198.51.100.1", status: "down", status_translated: "Offline",
      loss: "100.0 %", delay: "~" }
  ] });
  try {
    const r = await collectOpnsense(host, CRED, GRENZE);
    assert.equal(r.status, "crit");
    assert.match(r.note, /LTE_GW/);
    assert.equal(r.gateways.find(g => g.name === "LTE_GW").verlust, 100);
  } finally { srv.close(); }
});

/* OPNsense schreibt „none“, wenn ein Gateway steht und nicht überwacht
   wird. Das als unbekannt zu lesen ließe die halbe Tabelle grau. */
test("„none“ heißt in Ordnung, nicht unbekannt", async () => {
  const { srv, host } = await an({ gateways: [
    { name: "WAN_GW", address: "192.0.2.1", status: "none", loss: "0.0 %", delay: "8 ms" }
  ] });
  try {
    const r = await collectOpnsense(host, CRED, GRENZE);
    assert.equal(r.status, undefined, "kein Befund");
  } finally { srv.close(); }
});

test("Verlust ohne Ausfall ist eine Warnung", async () => {
  const { srv, host } = await an({ gateways: [
    { name: "WAN_GW", address: "192.0.2.1", status: "loss", loss: "6.0 %", delay: "12 ms" }
  ] });
  try {
    const r = await collectOpnsense(host, CRED, GRENZE);
    assert.equal(r.status, "warn");
    assert.match(r.note, /6 % Verlust/);
  } finally { srv.close(); }
});

test("Kennt die Fassung den Endpunkt nicht, bleibt der Gateway-Zustand leer statt grün", async () => {
  const { srv, host } = await an({ gateways: false });
  try {
    const r = await collectOpnsense(host, CRED, GRENZE);
    assert.equal(r.gateways, null);
    assert.equal(r.gwFehler, undefined, "ein fehlender Endpunkt ist kein Befund");
  } finally { srv.close(); }
});

test("Ein gesperrter Gateway-Zweig ist dagegen einer", async () => {
  const { srv, host } = await an({ gateways: 403 });
  try {
    const r = await collectOpnsense(host, CRED, GRENZE);
    assert.equal(r.status, "warn");
    assert.match(r.note, /403/);
  } finally { srv.close(); }
});

/* ---------- Zustandstabelle ---------- */
test("Die Zustandstabelle wird gefunden, auch wenn sie in einem Unterobjekt liegt", async () => {
  const { srv, host } = await an();
  try {
    const r = await collectOpnsense(host, CRED, GRENZE);
    assert.equal(r.states, 12450);
    assert.equal(r.statesMax, 100000);
    assert.equal(r.statesPct, 12);
  } finally { srv.close(); }
});

test("Liegt sie flach im Antwortobjekt, wird sie ebenso gefunden", async () => {
  const { srv, host } = await an({ states: { current_entries: 500, limit: 1000 } });
  try {
    assert.equal((await collectOpnsense(host, CRED, GRENZE)).statesPct, 50);
  } finally { srv.close(); }
});

test("Eine volle Zustandstabelle ist ein eigener Befund", async () => {
  const { srv, host } = await an({
    states: { current_entries: 95_000, limit: 100_000 },
    gateways: [{ name: "WAN_GW", status: "none", loss: "0.0 %" }]
  });
  try {
    const r = await collectOpnsense(host, CRED, GRENZE);
    assert.equal(r.status, "crit");
    assert.match(r.note, /Zustandstabelle zu 95 %/);
  } finally { srv.close(); }
});

test("Fehlt der Endpunkt, bleibt die Zustandstabelle unbekannt statt leer", async () => {
  const { srv, host } = await an({ states: false, gateways: [{ name: "W", status: "none", loss: "0.0 %" }] });
  try {
    const r = await collectOpnsense(host, CRED, GRENZE);
    assert.equal(r.states, null);
    assert.equal(r.statesPct, null);
    assert.equal(r.status, undefined, "unbekannt ist kein Befund");
  } finally { srv.close(); }
});

/* ---------- CARP ---------- */
test("Die CARP-Rolle wird gelesen, dreht die Ampel aber nicht", async () => {
  const { srv, host } = await an({ gateways: [{ name: "W", status: "none", loss: "0.0 %" }] });
  try {
    const r = await collectOpnsense(host, CRED, GRENZE);
    assert.equal(r.carp, "MASTER");
    assert.equal(r.carpWartung, false);
    assert.equal(r.status, undefined, "eine Rolle ist kein Befund");
    assert.match(r.note, /CARP MASTER/);
  } finally { srv.close(); }
});

test("BACKUP wird als solches gemeldet, MASTER sticht", async () => {
  const nur = await an({ carp: [{ interface: "vtnet1", mode: "carp", status: "BACKUP" }],
    gateways: [{ name: "W", status: "none", loss: "0.0 %" }] });
  try {
    assert.equal((await collectOpnsense(nur.host, CRED, GRENZE)).carp, "BACKUP");
  } finally { nur.srv.close(); }

  const gemischt = await an({ carp: [
    { interface: "vtnet1", mode: "carp", status: "BACKUP" },
    { interface: "vtnet0", mode: "carp", status: "MASTER" }
  ], gateways: [{ name: "W", status: "none", loss: "0.0 %" }] });
  try {
    assert.equal((await collectOpnsense(gemischt.host, CRED, GRENZE)).carp, "MASTER",
      "trägt auch nur eine Adresse, trägt dieses Gerät");
  } finally { gemischt.srv.close(); }
});

test("Der Wartungsmodus wird angesagt — dieses Gerät trägt absichtlich nicht", async () => {
  const { srv, host } = await an({
    carp: [{ interface: "vtnet1", mode: "carp", status: "MAINTENANCE" }],
    gateways: [{ name: "W", status: "none", loss: "0.0 %" }]
  });
  try {
    const r = await collectOpnsense(host, CRED, GRENZE);
    assert.equal(r.carpWartung, true);
    assert.match(r.note, /Wartungsmodus/);
  } finally { srv.close(); }
});

test("Ohne CARP bleibt das Feld leer statt „nicht aktiv“ zu behaupten", async () => {
  const { srv, host } = await an({ carp: false });
  try {
    assert.equal((await collectOpnsense(host, CRED, GRENZE)).carp, null);
  } finally { srv.close(); }
});

/* Virtuelle Adressen gibt es auch ohne CARP — eine IP-Alias-Zeile ist
   keine CARP-Rolle. */
test("Eine virtuelle Adresse ohne CARP zählt nicht als Rolle", async () => {
  const { srv, host } = await an({
    carp: [{ interface: "vtnet1", mode: "ipalias", status: "" }],
    gateways: [{ name: "W", status: "none", loss: "0.0 %" }]
  });
  try {
    assert.equal((await collectOpnsense(host, CRED, GRENZE)).carp, null);
  } finally { srv.close(); }
});

/* ============================================================
   Die Adressen nach außen

   Am Standort stand die WAN-Adresse bisher so, wie sie jemand einmal
   eingetragen hat. Bei einem Anschluss, der sich täglich eine neue
   holt, ist das nach 24 Stunden eine Zahl ohne Bedeutung — und niemand
   merkt es, weil sie nie geprüft wurde.
   ============================================================ */

test("Die WAN-Adresse wird gelesen, nicht abgeschrieben", async () => {
  const { srv, host } = await an();
  try {
    const r = await collectOpnsense(host, CRED);
    assert.equal(r.wan, "203.0.113.17");
    assert.equal(r.wanPraefix, 29);
    assert.equal(r.wan6, "2001:db8:1::17");
    assert.equal(r.wanIface, "wan");
    assert.equal(r.wanPrivat, false);
  } finally { srv.close(); }
});

/* Ein Dienst auf einer zweiten öffentlichen Adresse ist von außen
   genauso erreichbar wie einer auf der ersten. Wer hier nur die erste
   sieht, sucht im Zweifel am falschen Ende. */
test("IP-Aliase auf der WAN-Schnittstelle zählen mit", async () => {
  const { srv, host } = await an();
  try {
  const r = await collectOpnsense(host, CRED);
  const wan = r.uplinks.find(u => u.name === "wan");
  assert.equal(wan.aliase.length, 2, "die erste Adresse ist keine weitere");
  assert.deepEqual(wan.aliase.map(a => a.ip), ["203.0.113.18", "203.0.113.19"]);
  assert.equal(r.wanAliase, 2);
  assert.equal(wan.ipv6.ip, "2001:db8:1::17", "die IPv6 steht als eigene Adresse, nicht als Alias");

  /* Eine geteilte Adresse gehört diesem Gerät nur, solange es MASTER
     ist — das gehört dazugeschrieben und nicht verschwiegen. */
  const carp = wan.aliase.find(a => a.ip === "203.0.113.19");
  assert.equal(carp.vhid, "10");
  assert.equal(carp.carp, "master");
  } finally { srv.close(); }
});

/* Nicht der Name entscheidet, sondern das Gateway: ein zweiter Anschluss
   heißt selten „WAN", und ein ungewöhnlich benannter wäre sonst
   unsichtbar. */
test("Als Anschluss nach außen gilt, woran ein Gateway hängt", async () => {
  const a = await an();
  try {
    const r = await collectOpnsense(a.host, CRED);
    assert.deepEqual(r.uplinks.map(u => u.name), ["wan"], "das LAN hat kein Gateway");
  } finally { a.srv.close(); }

  const b = await an({
    uebersicht: [
      { device: "igb0", identifier: "opt3", description: "Glasfaser Köln", status: "up",
        link_type: "pppoe", addr4: "198.51.100.44/32", ipv4: [{ ipaddr: "198.51.100.44/32" }],
        gateways: ["FTTH_GW"] },
      { device: "igb1", identifier: "lan", description: "LAN", status: "up",
        addr4: "10.0.0.1/24", ipv4: [{ ipaddr: "10.0.0.1/24" }], gateways: [] }
    ]
  });
  try {
    const umbenannt = await collectOpnsense(b.host, CRED);
    assert.deepEqual(umbenannt.uplinks.map(u => u.name), ["opt3"]);
    assert.equal(umbenannt.wan, "198.51.100.44");
    assert.equal(umbenannt.uplinks[0].art, "pppoe");
  } finally { b.srv.close(); }
});

/* Eine private Adresse am WAN ist die Wahrheit über die Schnittstelle
   und nicht die Adresse, unter der der Standort im Internet zu finden
   ist. Wer das verschweigt, führt genauso in die Irre wie ein veralteter
   Eintrag von Hand. */
test("Eine private Adresse am Anschluss wird als solche gemeldet", async () => {
  const { srv, host } = await an({
    uebersicht: [
      { device: "vtnet1", identifier: "wan", description: "WAN", status: "up", link_type: "dhcp",
        addr4: "192.168.100.2/24", ipv4: [{ ipaddr: "192.168.100.2/24" }], gateways: ["WAN_GW"] }
    ]
  });
  try {
    const r = await collectOpnsense(host, CRED);
    assert.equal(r.wan, "192.168.100.2");
    assert.equal(r.wanPrivat, true);
  } finally { srv.close(); }
});

/* Auch ein Tunnel trägt ein Gateway, und OPNsense nennt ihn gern zuerst.
   So stand das Transfernetz eines WireGuard-Tunnels als WAN-Adresse da. */
test("Ein Tunnel ist kein Anschluss nach außen, auch wenn er zuerst genannt wird", async () => {
  const v4 = (device, identifier, ip, mehr = {}) => ({ device, identifier, status: "up", addr4: ip, ipv4: [{ ipaddr: ip }], gateways: ["GW"], ...mehr });
  const lies = async uebersicht => {
    const { srv, host } = await an({ uebersicht });
    try { return await collectOpnsense(host, CRED); } finally { srv.close(); }
  };
  const a = await lies([v4("wg3", "opt12", "192.168.255.9/30"), v4("pppoe1", "opt6", "198.51.100.44/32")]);
  assert.equal(a.wan, "198.51.100.44");
  assert.equal(a.wanIface, "opt6");
  assert.equal(a.uplinks.length, 2, "auf der Geräteseite stehen weiter beide");

  const b = await lies([v4("vlan0.255", "opt5", "192.168.255.22/29"), v4("wg1", "opt4", "10.0.55.6/30"), v4("vtnet0", "wan", "192.168.1.201/24")]);
  assert.equal(b.wan, "192.168.1.201", "sind alle privat, entscheidet die Kennung");

  const c = await lies([v4("vtnet0", "wan", "198.51.100.7/22", { addr6: "fe80::1:2/64", ipv6: [{ ipaddr: "fe80::1:2/64" }] })]);
  assert.equal(c.wan6, null, "eine Adresse, die nur auf der Leitung gilt, ist keine WAN-Adresse");
});

test("Ohne Schnittstellenübersicht wird keine Adresse erfunden", async () => {
  const { srv, host } = await an({ uebersicht: false });
  try {
    const r = await collectOpnsense(host, CRED);
    assert.equal(r.uplinks, null);
    assert.equal(r.wan, undefined, "lieber eine Lücke als eine geratene Adresse");
  } finally { srv.close(); }
});
