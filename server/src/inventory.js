/* Bestand laden, prüfen und zurückschreiben.

   Die YAML-Datei bleibt die Wahrheit — die Admin-Oberfläche schreibt
   in dieselbe Datei, die man auch von Hand bearbeiten kann. Vor jedem
   Schreiben wird eine Sicherung abgelegt, damit ein Fehlgriff in der
   Oberfläche nichts kostet. */

import fs from "node:fs";
import path from "node:path";
import YAML from "yaml";
import { normalizeWartung } from "./wartung.js";

export const DEFAULTS = {
  interval: 15, timeout: 4, history: 120, fail_threshold: 3,
  /* Wie viele gelbe Runden in Folge es für eine Störmeldung braucht. Eine
     einzelne ist meist ein verlorenes Paket; Rot wartet darauf nicht. */
  warn_threshold: 2,
  slow_ms: 800, tls_warn_days: 30, tls_crit_days: 14,
  icmp: true, listen: 8080, bind: "0.0.0.0",
  /* Belegungsschwellen für Platten, Speicher und Arbeitsspeicher. Sie
     galten bislang als Zahlen im Sammler; hier stehen sie, weil sie eine
     Betriebsentscheidung sind und keine Eigenschaft des Herstellers.

     Ein voller Speicher ist nicht überall dasselbe: ein Proxmox-Host, der
     seit Jahren bei 93 % läuft, weil es nicht anders geht, ist kein
     Notfall — eine jede Nacht wiederkehrende rote Ampel dagegen bringt
     eine Überwachung um ihren Zweck, weil man sie zu ignorieren lernt.
     Deshalb lassen sich diese vier Werte **je System** überschreiben
     (`schwellen:` am Eintrag, siehe `schwellenFuer`). */
  disk_warn: 80, disk_crit: 90,
  ram_warn: 85, ram_crit: 95,
  /* Zeitreihen: ein Punkt je Takt (Sekunden), aufbewahrt über so viele
     Tage. Beides kostet Platz auf dem Volume — siehe verlauf.js. */
  verlauf_takt: 60, verlauf_tage: 30,
  /* Wie oft eine Kachel der Startseite ihre Adresse abruft, wenn dort
     „prüfen" gesetzt ist. Fremde Seiten alle 15 s abzurufen wäre unhöflich. */
  link_takt: 60,
  /* Wann eine Warteschlange auf dem Mail Gateway auffällt. Zurückgestellte
     Mail ist nicht gleich Ausfall — Postfix stellt sie später zu, und ein
     einzelner unerreichbarer Empfänger gehört zum Betrieb. Auffällig wird
     erst die Menge, und richtig auffällig wird das Alter: was seit zehn
     Stunden liegt, geht nicht von selbst weg. */
  mail_queue_warn: 25, mail_queue_crit: 100,
  /* Eigener Takt für den Mail Gateway. Der Durchlauf kommt alle 15 s; die
     Tagesstatistik ändert sich darin nicht messbar, und `qshape` startet
     je Abruf einen Prozess auf dem Gerät. Betriebswerte (Auslastung,
     Warteschlange, Dienste) im ersten Takt, Statistik, Quarantäne,
     Signaturen und Paketstand im zweiten. Die Erreichbarkeit misst
     weiterhin der Prober in jedem Durchlauf. */
  pmg_takt: 60, pmg_takt_lang: 300,
  /* Dasselbe für Mailcow, und aus demselben Grund — dort kommt einer
     hinzu: mehrere Abfragen lassen mailcow einen Befehl *in* einem
     Container ausführen (`mailq` in postfix, `df` in dovecot). Das ist
     nichts, was man alle 15 Sekunden auslöst. */
  mailcow_takt: 60, mailcow_takt_lang: 300,
  /* Ab wann ein einzelnes Postfach auffällt. Ein volles Postfach weist
     Mail ab, während der Dienst tadellos läuft — der Ausfall trifft
     einen Menschen und niemanden sonst, und gemeldet wird er von
     niemandem. Tiefer als die Plattengrenzen, weil hier nichts
     nachwächst: die Quote ist gesetzt, nicht gewachsen. */
  mailbox_voll_warn: 95,
  /* Ab welcher Kanalbelegung ein Funkband auffällt. `cu_total` zählt
     eigenen und fremden Verkehr zusammen — es ist die Zahl, die erklärt,
     warum ein WLAN „langsam" ist, obwohl jeder AP grün dasteht.

     Bewusst hoch angesetzt: 2,4 GHz liegt in jeder bewohnten Gegend
     tagsüber bei 40 bis 60 %, und eine Ampel, die das täglich anzeigt,
     ist nach zwei Wochen abtrainiert. Erst jenseits von 80 % geht
     spürbar nichts mehr durch. */
  wlan_kanal_warn: 80,
  /* Ein eigensigniertes Zertifikat bezeugt keine Herkunft — es trägt nur
     einen Schlüssel. Läuft es ab, ändert sich für den Betrieb nichts:
     wer es gestern angenommen hat, nimmt es heute an, und geprüft hat es
     ohnehin niemand. Eine rote Ampel dafür ist keine Störung, sondern
     genau die Meldung, die man zu übergehen lernt — und mit ihr die
     nächste, die zählt.

     Deshalb bleibt es hier unbewertet. Angezeigt wird es weiter, in der
     Zertifikatsliste ausdrücklich als „nicht bewertet": verschwiegen wird
     nichts, es leuchtet nur nicht. Wer die Ampel doch will, setzt `false`;
     Zertifikate einer echten Ausgabestelle sind davon nie betroffen. */
  tls_selfsigned_ignore: true
};

/* Welche Prüfungen ein Systemtyp von Haus aus bekommt, wenn nichts
   ausdrücklich konfiguriert ist. Der Standardport steht am Typ, damit
   „Proxmox hinzufügen“ in der Oberfläche mit zwei Feldern auskommt. */
export const TYPES = {
  pve:       { label: "Proxmox VE",           port: 8006, api: "proxmox",   zugang: "API-Token" },
  pbs:       { label: "Proxmox Backup Server",port: 8007, api: "proxmox",   zugang: "API-Token" },
  pmg:       { label: "Proxmox Mail Gateway", port: 8006, api: "pmg",       zugang: "Benutzer und Passwort (Rolle Auditor)" },
  opnsense:  { label: "OPNsense",             port: 443,  api: "opnsense",  zugang: "API-Schlüssel und Secret" },
  pfsense:   { label: "pfSense",              port: 443,  api: "pfsense",   zugang: "API-Schlüssel (Paket pfSense-pkg-API)" },
  truenas:   { label: "TrueNAS SCALE",        port: 443,  api: null },
  mailcow:   { label: "Mailcow",              port: 443,  api: "mailcow",   zugang: "API-Schlüssel (Read-Only)" },
  adguard:   { label: "AdGuard Home",         port: 443,  api: "adguard",   zugang: "Benutzer und Passwort" },
  portainer: { label: "Portainer",            port: 9443, api: "portainer", zugang: "API-Token" },
  unifi:     { label: "UniFi Controller",     port: 443,  api: "unifi",     zugang: "Benutzer und Passwort eines lokalen Kontos (Rolle Viewer) oder ein API-Schlüssel" },
  hass:      { label: "Home Assistant",       port: 8123, api: null },
  other:     { label: "Sonstiges",            port: 443,  api: null }
};

export class InventoryError extends Error {}

/* ---------- Standortkürzel ----------
   Vier Stellen, Land und Stadt: DEKO für Deutschland/Köln, ATWI für
   Österreich/Wien. Feste Breite, weil das Kürzel in der Filterleiste, in
   der Topologie und in jeder Tabellenzeile steht — unterschiedlich lange
   Kürzel lassen diese Spalten springen.

   Geprüft wird beim Schreiben, nicht beim Lesen: ein bestehender Bestand
   mit älteren Kürzeln muss weiter starten. Sonst nähme eine Formalie die
   ganze Überwachung mit. */
export const KUERZEL_MUSTER = /^[A-Z][A-Z0-9]{3}$/;

export function normalizeKuerzel(s) {
  return String(s ?? "").trim().toUpperCase();
}

/* Gibt den Grund zurück, warum es nicht taugt — oder null, wenn es passt. */
/* Gemessen wird eine Adresse, kein Netz: „10.99.0.0/30" lässt `ping` mit
   „Name nicht auflösbar" scheitern, und das sieht in der Tunnelzeile aus
   wie eine tote Strecke.

   Geprüft wird — wie beim Standortkürzel — **beim Schreiben, nicht beim
   Lesen**. Ein bestehender Bestand muss weiter starten, auch wenn dort
   etwas Krummes steht. Sonst nähme eine Formalie die ganze Überwachung
   mit, und der Dienst, der Ausfälle melden soll, wäre selbst der Ausfall.
   Gibt den Grund zurück oder null. */
export function pruefeProbeIp(ip) {
  const s = String(ip ?? "").trim();
  if (!s) return null;                      /* kein Messziel ist erlaubt */
  if (s.includes("/")) return `„${s}" ist ein Netz — gemessen wird eine einzelne Adresse, die Maske gehört weg.`;
  if (/\s/.test(s)) return `„${s}" enthält ein Leerzeichen — es gehört genau eine Adresse in dieses Feld.`;
  return null;
}

export function pruefeKuerzel(short) {
  const k = normalizeKuerzel(short);
  if (!k) return "Kürzel fehlt — vier Stellen, Land und Stadt (z. B. DEKO für Deutschland/Köln).";
  if (k.length !== 4) return `„${k}" hat ${k.length} Stellen — es müssen genau vier sein (Land + Stadt, z. B. DEKO).`;
  if (!KUERZEL_MUSTER.test(k)) return `„${k}" enthält Unerlaubtes — nur Buchstaben und Ziffern, die erste Stelle ein Buchstabe.`;
  return null;
}

/* ---------- Lesen ---------- */
export function load(file) {
  let raw;
  try { raw = fs.readFileSync(file, "utf8"); }
  catch (e) {
    if (e.code === "ENOENT") throw new InventoryError(`Bestandsdatei nicht gefunden: ${file}`);
    throw e;
  }
  let doc;
  try { doc = YAML.parse(raw) || {}; }
  catch (e) { throw new InventoryError(`YAML lässt sich nicht lesen: ${e.message}`); }
  return normalize(doc);
}

export function normalize(doc) {
  const settings = { ...DEFAULTS, ...(doc.settings || {}) };
  const sites = (doc.sites || []).map(s => ({
    ...s, id: String(s.id),
    ...(s.short ? { short: normalizeKuerzel(s.short) } : {})
  }));
  const hosts = (doc.hosts || []).map(h => normalizeHost(h));
  const tunnels = (doc.tunnels || []).map(t => normalizeTunnel(t));
  const links = (doc.links || []).map(g => ({
    group: g.group,
    items: (g.items || []).map(i => normalizeLink(i))
  }));
  const wartung = (Array.isArray(doc.wartung) ? doc.wartung : []).map(normalizeWartung);
  /* Von Hand kopiert und die Kennung vergessen: beide bleiben, jedes für
     sich bearbeitbar. */
  wartung.forEach((w, i) => { while (wartung.slice(0, i).some(x => x.id === w.id)) w.id += "-2"; });
  validate({ settings, sites, hosts, tunnels, links });
  return { settings, sites, hosts, tunnels, links, wartung };
}

/* ---------- Schwellwerte je System ----------

   Am Eintrag darf `schwellen:` stehen und einzelne der globalen Werte
   überschreiben:

     - { id: pve-01, type: pve, …, schwellen: { disk_warn: 93, disk_crit: 97 } }

   Angegeben wird nur, was abweicht — der Rest kommt weiter aus den
   Einstellungen. Ein leeres Objekt wird entfernt statt als `schwellen: {}`
   in die Datei geschrieben. */
export const SCHWELLNAMEN = ["disk_warn", "disk_crit", "ram_warn", "ram_crit"];

export function normalizeSchwellen(s) {
  if (!s || typeof s !== "object" || Array.isArray(s)) return null;
  const out = {};
  for (const k of SCHWELLNAMEN) {
    if (s[k] === null || s[k] === undefined || s[k] === "") continue;
    const n = Number(s[k]);
    if (Number.isFinite(n)) out[k] = Math.round(n);
  }
  return Object.keys(out).length ? out : null;
}

/* Die Werte, die für dieses System tatsächlich gelten: die globalen, von
   den eigenen überschrieben. Sammler und Oberfläche fragen beide hier —
   sonst zeigte die Oberfläche eine Zahl an, nach der gar nicht gemessen
   wird. */
export function schwellenFuer(host, settings = {}) {
  const out = {};
  for (const k of SCHWELLNAMEN) out[k] = settings[k] ?? DEFAULTS[k];
  for (const k of SCHWELLNAMEN) if (host?.schwellen?.[k] != null) out[k] = host.schwellen[k];
  return out;
}

export function normalizeHost(h) {
  const host = { ...h, id: String(h.id) };
  host.name = host.name || host.id;
  host.type = host.type || "other";
  host.monitor = host.monitor !== false;
  const schwellen = normalizeSchwellen(host.schwellen);
  if (schwellen) host.schwellen = schwellen; else delete host.schwellen;
  /* Ein einzelnes System, dessen Zertifikat nie eine Ampel bekommt —
     unabhängig davon, wer es ausgestellt hat. Gemessen und angezeigt wird
     es weiter; nur bewertet nicht. Falsch steht in der Datei nur, was
     gesetzt ist: ein `tls_ignore: false` an jedem Eintrag wäre Lärm. */
  if (host.tls_ignore) host.tls_ignore = true; else delete host.tls_ignore;
  if (!host.url && host.ip) {
    const port = TYPES[host.type]?.port ?? 443;
    host.url = `https://${host.ip}${port === 443 ? "" : ":" + port}`;
  }
  host.checks = (host.checks && host.checks.length) ? host.checks : defaultChecks(host);
  return host;
}

/* ---------- Tunnel ----------
   Ein Tunnel darf WireGuard-Peers benennen, die eine Firewall meldet:

     peer:  { host: fw-01, iface: wg0, name: WG-Schweiz, key: Aqujl… }
     peerB: { host: fw-02, iface: wg0, name: WG-Köln,    key: Kx7Qd… }

   Zwei, weil eine Strecke zwei Enden hat. Jede Firewall kennt nur die
   jeweils andere Seite: fw-01 meldet einen Peer namens „Schweiz", fw-02
   einen namens „Köln" — dasselbe Kabel, zweimal beschrieben. Wer nur ein
   Ende verknüpft, bekommt in der Gegenstellenliste eine Zeile, die
   „keiner Strecke zugeordnet" behauptet, obwohl sie mitten in einer
   liegt. Mit beiden Enden stimmt die Zuordnung in beide Richtungen, und
   die Angaben lassen sich gegeneinander halten: sagt das eine Ende
   „Handshake vor 20 Sekunden" und das andere „vor zwei Stunden", ist die
   Verknüpfung falsch oder es sind zwei verschiedene Tunnel.

   Der öffentliche Schlüssel ist die belastbare Kennung — er bleibt, wenn
   der Peer auf der Firewall umbenannt wird. Name und Interface stehen
   trotzdem dabei: als lesbare Beschriftung und als Rückfall für Bestände,
   die von Hand gepflegt wurden und den Schlüssel nicht kennen.

   Ein leerer Peer wird entfernt statt als null geführt — sonst stünde nach
   jedem Lösen der Verknüpfung ein `peer: null` in der Datei. Ein Peer mit
   Inhalt bleibt dagegen stehen, auch wenn er unvollständig ist: über den
   soll sich die Prüfung beschweren, statt ihn stillschweigend fallen zu
   lassen. Wer von Hand etwas Halbes einträgt, hat eine Meldung verdient
   und keine Verknüpfung, die einfach nicht da ist. */
export const PEERFELDER = ["host", "iface", "name", "key"];

function normalizePeer(p) {
  if (!p || typeof p !== "object" || Array.isArray(p)) return null;
  const out = {};
  for (const k of PEERFELDER) if (p[k]) out[k] = String(p[k]);
  return Object.keys(out).length ? out : null;
}

export function normalizeTunnel(t) {
  const o = { ...t, id: String(t.id) };
  const a = normalizePeer(o.peer);
  const b = normalizePeer(o.peerB);
  /* Ein zweites Ende ohne erstes gibt es nicht: wer nur das ferne Ende
     verknüpft, hat kein halbes Paar, sondern schlicht einen Peer. Der
     rückt auf, damit alles Weitere sich auf `peer` verlassen darf. */
  if (!a && b) { o.peer = b; delete o.peerB; }
  else {
    if (a) o.peer = a; else delete o.peer;
    if (b) o.peerB = b; else delete o.peerB;
  }
  /* Leerzeichen vor oder hinter der Adresse sind kein Fehler, sondern ein
     Tippfehler — und einer, der `ping` mit „Name nicht auflösbar"
     scheitern lässt. Er wird hier stillschweigend weggeräumt statt
     gemeldet: gemeint war offensichtlich die Adresse. */
  if (o.probe?.ip) o.probe = { ...o.probe, ip: String(o.probe.ip).trim() };
  if (o.probe && !o.probe.ip) delete o.probe;
  /* Das Interface steht in der Datei nur, wenn es von Hand gesetzt wurde.
     Bei einer Verknüpfung meldet es die Firewall — und die Oberfläche
     schickt dann ausdrücklich `null`, damit die alte, getippte Angabe
     nicht als zweite Quelle danebenstehen bleibt. */
  if (o.iface === null || o.iface === undefined || o.iface === "") delete o.iface;
  return o;
}

/* Aus url und ip die naheliegenden Prüfungen ableiten. */
export function defaultChecks(host) {
  const checks = [];
  if (host.ip) checks.push({ kind: "icmp" });
  if (host.url) {
    let u;
    try { u = new URL(host.url); } catch { u = null; }
    if (u) {
      const port = Number(u.port) || (u.protocol === "https:" ? 443 : 80);
      checks.push({ kind: "tcp", port });
      if (u.protocol === "https:") checks.push({ kind: "tls", port });
    }
  }
  for (const c of typChecks(host)) checks.push(c);
  if (!checks.length) checks.push({ kind: "icmp" });
  return checks;
}

/* Prüfungen, die sich aus dem Typ ergeben und nicht aus der Adresse.

   Bislang genau eine: ein DNS-Filter wird nicht daran gemessen, ob seine
   Weboberfläche antwortet. Ein AdGuard mit gestorbenem Resolver hat 443
   weiter offen und sähe aus wie immer — während im Netz nichts mehr
   aufgelöst wird. Gefragt wird deshalb über UDP/53 mit einer echten
   Auflösung (siehe `dnsCheck` in probe.js), und weil ohne DNS praktisch
   alles stillsteht, gilt diese Prüfung als **wesentlich**: ihr Ausfall
   ist eine Störung, nicht ein Teilausfall neben einem grünen Port. */
export function typChecks(host) {
  if (host.type === "adguard") return [{ kind: "dns", port: 53, wesentlich: true }];
  return [];
}

/* ---------- Verknüpfungen der Startseite ----------
   Eine Kachel trägt entweder die Ampel eines verknüpften Systems oder,
   mit `pruefen: true`, die eigene Erreichbarkeit ihrer Adresse. Das
   Häkchen wird nur geschrieben, wenn es gesetzt ist — ein `pruefen: false`
   an jedem Lesezeichen wäre Lärm in der Datei. */
export function normalizeLink(i) {
  const item = { ...i };
  if (item.pruefen) item.pruefen = true; else delete item.pruefen;
  return item;
}

/* ---------- Prüfen ---------- */
export function validate(inv) {
  const errs = [];
  const siteIds = new Set(inv.sites.map(s => s.id));
  const hostIds = new Set();

  if (!inv.sites.length) errs.push("Mindestens ein Standort muss angelegt sein.");
  for (const s of inv.sites) {
    if (!s.id) errs.push("Ein Standort hat keine id.");
    if (!s.name) errs.push(`Standort ${s.id}: name fehlt.`);
  }
  for (const h of inv.hosts) {
    if (!h.id) { errs.push("Ein System hat keine id."); continue; }
    if (hostIds.has(h.id)) errs.push(`System ${h.id}: id ist doppelt vergeben.`);
    hostIds.add(h.id);
    if (!siteIds.has(h.site)) errs.push(`System ${h.id}: Standort „${h.site}“ ist nicht angelegt.`);
    if (!h.ip && !h.url) errs.push(`System ${h.id}: weder ip noch url — nichts zu prüfen.`);
    if (h.url) { try { new URL(h.url); } catch { errs.push(`System ${h.id}: url „${h.url}“ ist keine gültige Adresse.`); } }
    /* Eigene Schwellwerte dürfen fehlen, aber nicht unsinnig sein: eine
       Warnung oberhalb der kritischen Grenze wäre nie zu sehen, und ein
       Prozentwert jenseits von 100 nie zu erreichen. Beides sähe aus wie
       „überwacht" und wäre es nicht. */
    for (const k of SCHWELLNAMEN) {
      const v = h.schwellen?.[k];
      if (v == null) continue;
      if (!(v >= 1 && v <= 100)) errs.push(`System ${h.id}: Schwellwert ${k} muss zwischen 1 und 100 liegen.`);
    }
    for (const paar of [["disk_warn", "disk_crit"], ["ram_warn", "ram_crit"]]) {
      const w = h.schwellen?.[paar[0]], c = h.schwellen?.[paar[1]];
      if (w != null && c != null && w > c)
        errs.push(`System ${h.id}: ${paar[0]} (${w}) liegt über ${paar[1]} (${c}) — die Warnung käme nie.`);
    }
    for (const c of h.checks || []) {
      if (!["tcp", "tls", "http", "dns", "icmp", "ts3"].includes(c.kind)) errs.push(`System ${h.id}: unbekannte Prüfung „${c.kind}“.`);
      if (["tcp", "tls"].includes(c.kind) && !(c.port > 0 && c.port < 65536)) errs.push(`System ${h.id}: Prüfung ${c.kind} braucht einen gültigen Port.`);
      /* Bei DNS ist der Port freiwillig — ohne Angabe wird 53 gefragt. Steht
         aber einer da, muss er taugen. */
      if (c.kind === "dns" && c.port != null && !(c.port > 0 && c.port < 65536)) errs.push(`System ${h.id}: Prüfung dns hat keinen gültigen Port.`);
      if (c.kind === "dns" && c.proto && !["udp", "tcp"].includes(c.proto)) errs.push(`System ${h.id}: Prüfung dns kennt nur „udp“ und „tcp“, nicht „${c.proto}“.`);
      /* Wie bei DNS: der Port darf fehlen — ohne Angabe wird 9987
         gefragt, der Werksport. Steht einer da, muss er taugen. */
      if (c.kind === "ts3" && c.port != null && !(c.port > 0 && c.port < 65536)) errs.push(`System ${h.id}: Prüfung ts3 hat keinen gültigen Port.`);
    }
  }
  for (const t of inv.tunnels) {
    if (!siteIds.has(t.a) || !siteIds.has(t.b)) errs.push(`Tunnel ${t.id}: Standort a oder b ist nicht angelegt.`);
    for (const [feld, p] of [["peer", t.peer], ["peerB", t.peerB]]) {
      if (!p) continue;
      const wo = feld === "peer" ? "Der Peer" : "Der Peer am anderen Ende";
      if (!p.host) errs.push(`Tunnel ${t.id}: Beim Peer fehlt das System, das ihn meldet (${feld}.host).`);
      else if (!hostIds.has(p.host)) errs.push(`Tunnel ${t.id}: ${wo} soll von „${p.host}“ gelesen werden — dieses System ist nicht angelegt.`);
      if (!p.key && !p.name) errs.push(`Tunnel ${t.id}: ${wo} hat keine Kennung — es braucht den öffentlichen Schlüssel oder wenigstens den Namen.`);
    }
    /* Beide Enden auf demselben Gerät wären nicht zwei Enden, sondern
       zweimal dasselbe — und die Gegenprobe zwischen ihnen wertlos. */
    if (t.peer && t.peerB && t.peer.host === t.peerB.host && t.peer.key === t.peerB.key && t.peer.name === t.peerB.name)
      errs.push(`Tunnel ${t.id}: Beide Enden zeigen auf denselben Peer auf ${t.peer.host} — das andere Ende meldet eine andere Firewall.`);
    /* Eines von beidem muss es sein: entweder wird durch den Tunnel
       gemessen, oder die Firewall meldet den Handshake. Ohne beides gäbe
       es zu dieser Strecke schlicht nichts zu sagen. */
    if (!t.probe?.ip && !t.peer)
      errs.push(`Tunnel ${t.id}: weder probe.ip noch ein verknüpfter Peer — so ließe sich nichts messen.`);
  }
  for (const g of inv.links) for (const i of g.items) {
    if (i.host && !hostIds.has(i.host)) errs.push(`Verknüpfung „${i.name}“: System „${i.host}“ ist nicht angelegt.`);
    if (!i.host && !i.url) errs.push(`Verknüpfung „${i.name}“: weder host noch url.`);
    /* Geprüft werden kann nur eine Adresse, die auch abrufbar ist —
       sonst stünde an der Kachel für immer Rot, und schuld wäre ein
       Tippfehler, nicht die Seite. */
    if (i.pruefen && i.url) { try { new URL(i.url); } catch { errs.push(`Verknüpfung „${i.name}“: url „${i.url}“ lässt sich nicht abrufen — für „prüfen" braucht es eine vollständige Adresse mit http:// oder https://.`); } }
  }
  if (errs.length) throw new InventoryError(errs.join("\n"));
  return true;
}

/* ---------- Schreiben ---------- */
const HEADER = `# ============================================================
#  Leitstand — Bestand
#
#  Diese Datei wird von der Admin-Oberfläche gepflegt und lässt sich
#  ebenso von Hand bearbeiten. Nach einer Änderung von Hand genügt
#  ein Neuladen im Werkzeug (Verwaltung → Bestand neu einlesen).
#
#  Vor jedem Schreibvorgang wird inventory.yaml.bak angelegt.
# ============================================================

`;

export function save(file, inv) {
  validate(inv);
  const out = {
    settings: inv.settings,
    sites: inv.sites,
    hosts: inv.hosts.map(stripDerived),
    tunnels: inv.tunnels.map(normalizeTunnel),
    links: inv.links,
    /* Nur, wenn es welche gibt — eine leere Überschrift erklärt nichts. */
    ...(inv.wartung?.length ? { wartung: inv.wartung } : {})
  };
  const text = HEADER + YAML.stringify(out, { lineWidth: 0, defaultStringType: "PLAIN", singleQuote: false });
  if (fs.existsSync(file)) fs.copyFileSync(file, file + ".bak");
  const tmp = file + ".tmp";
  fs.writeFileSync(tmp, text, { mode: 0o640 });
  fs.renameSync(tmp, file);                       /* atomar ersetzen */
  return text;
}

/* Hat dieses System eine eigene Prüfliste, oder ist es die abgeleitete?

   Zwei Stellen brauchen dieselbe Antwort: das Schreiben (abgeleitete
   Prüfungen gehören nicht in die Datei) und die Verwaltung (der Schalter
   „Prüfungen selbst festlegen" muss zeigen, wie es wirklich steht).
   Zweimal dieselbe Rechnung wäre zweimal dieselbe Gelegenheit, sie
   auseinanderlaufen zu lassen. */
export function eigeneChecks(host) {
  return JSON.stringify(host?.checks || null) !== JSON.stringify(defaultChecks({ ...host, checks: null }));
}

/* Abgeleitete Prüfungen nicht mitschreiben — sonst friert die Datei
   Standardwerte ein, die sich später am Typ ändern sollen. */
function stripDerived(h) {
  const copy = { ...h };
  if (!eigeneChecks(h)) delete copy.checks;
  if (copy.monitor === true) delete copy.monitor;
  if (copy.name === copy.id) delete copy.name;
  return copy;
}

export function backupPath(file) { return file + ".bak"; }

/* ---------- Frühere Stände ----------

   Es gibt zwei davon, und sie beantworten verschiedene Fragen:

   `.bak`   — der Stand unmittelbar vor der letzten Änderung. Für den
              Fehlgriff von eben: einen Standort zu früh gelöscht, ein Feld
              falsch überschrieben.

   Archiv   — je ein Auszug pro Tag, an dem sich etwas geändert hat. Für
              die Frage, die später kommt: „was stand hier vor zwei Wochen?"
              Der Tag genügt als Kennung; wer am selben Tag zehnmal
              speichert, will nicht zehn Dateien, sondern den Stand des
              Tages. Die ältesten fallen heraus, sonst wächst das Volume
              unbemerkt.

   Beides sind Kopien derselben lesbaren YAML-Datei — mit einem Texteditor
   und `cp` kommt man auch ohne diese Oberfläche wieder an seinen Bestand. */

export function archivVerzeichnis(file) { return path.join(path.dirname(file), "archiv"); }

const ARCHIVNAME = /^inventory-(\d{4}-\d{2}-\d{2})\.yaml$/;

export function archiviere(file, behalten = 14, jetzt = new Date()) {
  if (!fs.existsSync(file)) return null;
  const dir = archivVerzeichnis(file);
  fs.mkdirSync(dir, { recursive: true });
  const tag = new Date(jetzt.getTime() - jetzt.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  const ziel = path.join(dir, `inventory-${tag}.yaml`);
  fs.copyFileSync(file, ziel);

  /* Aufräumen nach Namen, nicht nach Änderungszeit: der Name ist der Tag,
     um den es geht, und der ändert sich nicht, wenn jemand die Datei
     anfasst. */
  const alle = fs.readdirSync(dir).filter(n => ARCHIVNAME.test(n)).sort();
  const weg = alle.slice(0, Math.max(0, alle.length - behalten));
  for (const n of weg) { try { fs.rmSync(path.join(dir, n)); } catch {} }
  return { datei: ziel, tag, entfernt: weg.length, staende: alle.length - weg.length };
}

/* Was in einem früheren Stand steht, ohne ihn einzusetzen. Eine Sicherung
   blind zurückzuholen ist schlimmer als keine zu haben: man weiß erst
   hinterher, was man sich geholt hat. Unlesbares wird als solches
   gemeldet und nicht verschwiegen. */
export function beschreibe(datei) {
  if (!fs.existsSync(datei)) return null;
  const st = fs.statSync(datei);
  const info = { datei, name: path.basename(datei), zeit: st.mtime.toISOString(), groesse: st.size, lesbar: false };
  try {
    const inv = load(datei);
    return { ...info, lesbar: true,
      sites: inv.sites.length, hosts: inv.hosts.length, tunnels: inv.tunnels.length };
  } catch (e) { return { ...info, fehler: e.message }; }
}

/* Nur die Namen — jung zuerst. Zum Zählen und Aufräumen genügt das, und es
   kostet ein Verzeichnis statt vierzehn YAML-Zerlegungen. */
export function archivNamen(file) {
  const dir = archivVerzeichnis(file);
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter(n => ARCHIVNAME.test(n)).sort().reverse();
}

/* Mit Inhalt — für die Verwaltung, die zeigen soll, was in einem Stand
   steht, bevor jemand ihn zurückholt. */
export function archivListe(file) {
  const dir = archivVerzeichnis(file);
  return archivNamen(file).map(n => beschreibe(path.join(dir, n))).filter(Boolean);
}

/* Einen früheren Stand zurückholen.

   Geprüft wird die Quelle, bevor sie irgendetwas ersetzt — eine unlesbare
   Sicherung darf den laufenden Bestand nicht mitnehmen. Der bisherige Stand
   wird dabei zur neuen Sicherung: ein Fehlgriff lässt sich damit genauso
   zurücknehmen wie der Fehler, wegen dem man ihn gemacht hat. */
export function restore(file, quelle = backupPath(file)) {
  if (!fs.existsSync(quelle)) throw new InventoryError("Keine Sicherung vorhanden.");
  const inv = load(quelle);
  save(file, inv);
  return inv;
}

export function resolvePath(p) { return path.resolve(process.cwd(), p); }

/* Ein frisch angelegtes Volume ist leer. Statt mit „Datei nicht gefunden“
   abzubrechen, legt der Dienst einen Startbestand an — entweder die im Abbild
   mitgelieferte Vorlage oder, wenn es die nicht gibt, das kleinstmögliche
   gültige Gerüst. Alles Weitere kommt aus der Verwaltung. */
export const STARTER = `# Leitstand — Bestand
#
# Diese Datei wurde beim ersten Start angelegt. Systeme, Standorte und Tunnel
# lassen sich in der Oberfläche unter „Verwaltung“ pflegen; von Hand geht es
# ebenso. Nach einer Änderung von Hand: Verwaltung -> Bestand neu einlesen.

settings:
  interval: 15
  timeout: 4
  fail_threshold: 3
  warn_threshold: 2
  slow_ms: 800
  tls_warn_days: 30
  tls_crit_days: 14
  icmp: true

sites:
  - { id: hq, name: Zuhause, place: "", primary: true }

hosts: []
tunnels: []
links: []
`;

export function ensure(file, seedFrom = null) {
  if (fs.existsSync(file)) return { created: false, file };
  fs.mkdirSync(path.dirname(file), { recursive: true });

  let text = STARTER;
  if (seedFrom && fs.existsSync(seedFrom)) {
    try {
      const vorlage = fs.readFileSync(seedFrom, "utf8");
      normalize(YAML.parse(vorlage) || {});      /* nur übernehmen, wenn sie trägt */
      text = vorlage;
    } catch { /* Vorlage unbrauchbar — dann eben das Gerüst */ }
  }
  fs.writeFileSync(file, text, { mode: 0o640 });
  return { created: true, file, seeded: text !== STARTER };
}
