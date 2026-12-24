# Was noch zu tun ist

Diese Liste ist die Übergabe an den Nächsten — ob Mensch oder Claude. Jeder
Punkt steht für sich: **warum** er zählt, **wo** er anfängt, und **woran** man
erkennt, dass er fertig ist. Wer einen davon anfasst, sollte ihn ganz machen und
danach hier den Haken setzen, statt eine halbe Baustelle offen zu lassen.

Die Reihenfolge ist ein Vorschlag, keine Fessel. Was oben steht, fehlt am
meisten; „Kleinkram" unten sind Sachen, die im Betrieb aufgefallen sind und je
eine Sitzung von unter einer Stunde brauchen.

**Hausregeln** (gelten überall, siehe auch [ARCHITECTURE.md](ARCHITECTURE.md)):

- **Kein erfundener Wert.** Was eine Stufe nicht wissen kann, ist `null` und
  wird als Strich angezeigt. Ein Platzhalter in einer Überwachung ist schlimmer
  als eine Lücke, weil man ihm glaubt.
- **Nur lesen.** Jeder Zugang ist ein Konto ohne Schreibrechte.
- **Tests gehören dazu**, nicht hinterher: `cd server && npm test`. Geprüft wird
  gegen echte Ports und nachgebaute Dienste, nicht gegen Attrappen der eigenen
  Funktionen.
- Oberfläche, Meldungen, Commit-Texte und Kommentare sind **deutsch**.

---

## 1. Die Verwaltung ist ungeschützt — **erledigt**

Schreibende Aufrufe und alles unter `/api/admin/` brauchen eine Anmeldung
([`server/src/zugang.js`](server/src/zugang.js)): ein Passwort, beim ersten
Start erzeugt und einmal ins Protokoll geschrieben, Sitzung als Keks. Aufrufe
von fremden Seiten werden an der Herkunft erkannt und abgewiesen. Hinterlegte
Zugangsdaten schickt der Verbindungstest nur noch an die gespeicherte Adresse —
vorher genügten eine bekannte Kennung und eine fremde Adresse, um sich ein
Token zuschicken zu lassen. Lesende Endpunkte sind mit Absicht offen.

**Offen:** Anmeldung über den OIDC-Anbieter, falls es einmal mehrere Benutzer
mit verschiedenen Rechten geben soll.

---

## 2. Mehr Details je System — die fehlenden Sammler

**Warum.** Zwei von zwölf Systemtypen werden bisher nur angepingt — AdGuard
Home, Portainer, der Mail Gateway, Mailcow und zuletzt der UniFi Controller
sind dazugekommen. Sie stehen grün da, weil ein Port offen ist; was auf ihnen
los ist, weiß der Leitstand nicht. Genau das ist der Unterschied zwischen „das
Gerät antwortet" und „der Dienst tut, was er soll": ein TrueNAS mit einem
degradierten Pool antwortet tadellos.

**Wo.** Vorlage sind die fertigen Sammler — am nächsten liegen die beiden
zuletzt gebauten, weil sie klein sind:
[`adguard.js`](server/src/collectors/adguard.js) (Basic-Auth) und
[`portainer.js`](server/src/collectors/portainer.js) (Token im Kopf); ausführlicher
sind [`proxmox.js`](server/src/collectors/proxmox.js) und
[`opnsense.js`](server/src/collectors/opnsense.js).
Angemeldet wird in [`collectors/index.js`](server/src/collectors/index.js)
(`makeCollectors` und `TESTERS`), Zugangsfelder in
[`ui/assets/app.js`](ui/assets/app.js) (`zugangsFelder`), Endpunkte und
Kennzahlen je System stehen fertig recherchiert in
[`docs/DATA-SOURCES.md`](docs/DATA-SOURCES.md).

**Für jeden gilt:** Sammler liefert `{ ...kennzahlen, status?, note?, error? }`;
ein erreichbares System mit abgelehntem Zugang geht auf Gelb statt still ohne
Werte dazustehen; die Diagnose
([`server/src/diagnose.js`](server/src/diagnose.js)) zeigt jeden einzelnen
Aufruf mit Antwort; ein Test läuft gegen einen nachgebauten Dienst wie
[`server/test/fake-dienste.js`](server/test/fake-dienste.js). Für Sammler, die
sich wie AdGuard und Portainer verhalten (eine Kopfzeile, feste Pfade, JSON),
genügt in der Diagnose ein Eintrag in `EINFACH` — der Weg dorthin ist schon
gebaut.

- [x] **2.1 AdGuard Home** — gebaut:
      [`server/src/collectors/adguard.js`](server/src/collectors/adguard.js).
      Anmeldung mit Benutzer und Passwort der Oberfläche (einen eigenen
      Nur-Lese-Zugang kennt AdGuard nicht), gelesen werden `/control/status`,
      `/control/stats`, `/control/filtering/status` und `/control/dns_info`.
      Ampel: DNS-Dienst steht → rot; **Schutz oder Filterung abgeschaltet** →
      gelb (das sieht ein offener Port nie); Ø Bearbeitungszeit > 100 ms → gelb.
      Zwei Fallen sind unterwegs aufgefallen und stehen im Sammler beschrieben:
      das Statistikfenster ist einstellbar (24 h bis 90 Tage — der Sammler
      summiert bei Stundeneimern die letzten 24 und benennt sonst den echten
      Zeitraum), und `avg_processing_time` kommt je nach Fassung in Sekunden
      oder Millisekunden. **Nicht gebaut, weil die API es nicht hergibt:**
      Upstream-Fehler. Dafür gibt es keine Zahl — also steht dort keine.
- [ ] **2.2 TrueNAS SCALE** — `/api/v2.0/pool`, `/alert/list`, `/disk`.
      Pool-Zustand und Belegung, Scrub-Alter, SMART, Replikation. Ampel: Pool
      nicht `ONLINE` → rot, Scrub älter als 35 Tage → gelb.
- [x] **2.3 Portainer** — gebaut:
      [`server/src/collectors/portainer.js`](server/src/collectors/portainer.js).
      Die Zahlen kommen aus der Momentaufnahme, die Portainer je Umgebung
      ohnehin zieht (ein Aufruf für alles); die Containerliste wird nur geholt,
      um den Container zu **benennen**, der klemmt. Ampel: keine Umgebung
      antwortet → rot; einzelne Umgebung still, `unhealthy`, Neustartschleife
      oder Exit 137 → gelb mit Namen. Wichtig und leicht zu übersehen: fehlen
      die Rechte, liefert Portainer eine **leere Liste** statt einer
      Fehlermeldung — das wird ausdrücklich als Rechteproblem gemeldet, sonst
      stünde da eine ruhige Null, wo Dutzende Container laufen. **Nicht gebaut:**
      der Neustartzähler; er stünde nur in einem `inspect` je Container, und
      der Zustand `restarting` samt Exit-Code sagt dasselbe billiger.
- [x] **2.14 Proxmox Mail Gateway ausbauen** — gebaut, in einem **eigenen**
      Sammler: [`server/src/collectors/pmg.js`](server/src/collectors/pmg.js).
      Bis dahin standen dort vier Zahlen aus `/statistics/mail` — und die kamen
      nie an: der Sammler meldete sich mit `PMGAPIToken=…` an, und **PMG kennt
      keine API-Token**. Seine API-Beschreibung weist sie an jedem Endpunkt aus,
      sein Dienst weist sie ab (`die "API tokens not implemented"`). Zwei
      weitere Fehler steckten in denselben vier Zahlen: `timespan=86400` ist
      kein Parameter dieses Endpunkts (er will `starttime`), und das Feld heißt
      `spamcount_in`, nicht `spamin`.
      Nachgereicht, weil es erst am Gerät auffiel: der Rumpf des
      Anmelde-POST muss seine **Länge ansagen** — ohne `Content-Length`
      schickt Node ihn stückweise, und `pve-http-server` lehnt chunked mit
      einer 501 ab, bevor es die Zugangsdaten ansieht. Der nachgebaute
      Gateway tut das jetzt auch.
      Jetzt: Anmeldung per Ticket mit Wiederverwendung, Verkehr über 24 h,
      Warteschlange je Queue **mit Altersverteilung**, Quarantäne, Stand der
      ClamAV-Signaturen, alle Dienste, Verkehr je Domäne, Virenfunde mit Namen,
      Auslastung und `insync`. Ampel: Kerndienst steht, **ausgehender**
      Virenfund, volle Warteschlange oder volle Wurzel → rot; nicht
      abgeglichener Verbund, alte Mail in der Warteschlange, alte Signaturen →
      gelb. **Ausdrücklich keine Ampel** für eingehende Virenfunde: das ist der
      Zweck des Geräts, und eine Ampel, die täglich leuchtet, ist nach zwei
      Wochen abtrainiert. Eigener Takt (`pmg_takt`, `pmg_takt_lang`), weil
      `qshape` je Abruf einen Prozess auf dem Gateway startet.
- [x] **2.4 Mailcow** — gebaut:
      [`server/src/collectors/mailcow.js`](server/src/collectors/mailcow.js).
      Container, Warteschlange, Platz der Postfachablage und Auslastung des
      Wirts im Minutentakt; Domänen, Postfächer mit Quote, rspamd, Quarantäne
      und Sperren alle fünf Minuten — mehrere dieser Abfragen lassen mailcow
      einen Befehl **in** einem Container ausführen (`mailq` in Postfix, `df`
      in Dovecot), das ist nichts für alle 15 Sekunden.
      Der Fund, der die Anbindung prägt: **eine 401 heißt bei mailcow oft nicht
      „falscher Schlüssel"**, sondern „diese Adresse steht nicht in *allow
      from*" — welche Adresse mailcow gesehen hat, steht nur im Rumpf der
      Antwort und landet jetzt im Hinweis. Der zweite: die Warteschlange trägt
      **den Grund** je Nachricht (`Connection timed out`, `mailbox full`); das
      gibt kein anderes angebundene System her, und es ist die Zeile, wegen der
      man nachsieht. Ampel: Kern-Container steht, volle Ablage oder volle
      Warteschlange → rot; Zusatz-Container, alte Mail, ein Postfach über
      `mailbox_voll_warn` → gelb. **Aus der Quarantäne kommt die Zahl, nicht der
      Inhalt** — Betreff, Absender und Empfänger bleiben auf dem Mailserver.
      **Nicht gebaut:** die eigene RBL-Prüfung der ausgehenden Adresse; die
      käme von keiner API des Systems und gehört zum Prober.
- [x] **2.15 UniFi Network Controller** — gebaut:
      [`server/src/collectors/unifi.js`](server/src/collectors/unifi.js).
      Der Anlass ist der Satz, mit dem dieser Abschnitt anfängt: ein Access
      Point antwortet auf Ping, solange er Strom hat. Ob er beim Controller
      noch angemeldet ist, ob er seinen Uplink verloren hat und nur noch für
      sich sendet, ob der Kanal so belegt ist, dass nichts mehr durchgeht —
      davon sieht ein ICMP nichts.
      Zwei Wege hinein, und beide sind gebaut, weil beide vorkommen: die
      **klassische API** (Benutzer und Passwort, Sitzung als Keks) mit allen
      Zahlen, und die offizielle **Integration-API** (API-Schlüssel, ab
      Network 9) mit Zustand, Modell und Fassung. Mit einem Schlüssel wird
      zuerst die klassische versucht — nur sie kennt die Funkzahlen —, und
      bei Ablehnung auf die andere zurückgefallen. **Was benutzt wurde, steht
      an den Daten**: sonst sähe eine fehlende Kanalbelegung wie ein Fehler
      aus. Dazu zwei Präfixe: UniFi OS hängt alles unter `/proxy/network`,
      eine eigenständige Network Application nicht; das findet der erste
      geglückte Abruf heraus.
      Ampel: kein AP mehr verbunden → rot; einzelner AP getrennt oder
      **isoliert** → gelb mit Namen; Funkband über `wlan_kanal_warn` (80 %)
      → gelb mit Band, Kanal und Gerät. **Keine Ampel für anstehende
      Firmware** — sie steht immer irgendwo an und wäre nach zwei Wochen
      abtrainiert.
      **Nicht gelesen: die Clientliste.** `/stat/sta` nennt jedes Gerät im
      WLAN mit MAC, Hostname und Signalstärke; für die Frage „ist das WLAN
      gesund?" genügt die Anzahl. Eine Überwachung ist kein
      Anwesenheitsprotokoll.
      **Offen geblieben:** eine Zeitreihe je Access Point (Clients und
      Kanalbelegung über Tage). Die Ablage könnte es — die Schnittstellen
      einer Firewall führen bereits eine eigene Reihe je Leitung —, und die
      Frage „seit wann ist der Kanal voll?" wäre damit zu beantworten.

- [ ] **2.5 Home Assistant** — `/api/states`, `/api/config`. Entitäten gesamt
      und `unavailable`, Automationen, Fassung. Nicht verfügbare Entitäten sind
      meist Information, keine Störung — gruppierte Ausfälle hinter einem
      Zigbee-Router sind die Ausnahme und der eigentliche Fund.
- [~] **2.6 pfSense** — gebaut, in der Praxis aber meist nicht nutzbar:
      [`server/src/collectors/pfsense.js`](server/src/collectors/pfsense.js).
      **Das Paket `pfSense-pkg-API` steht nicht im Paketverzeichnis von
      pfSense** — es ist ein Fremdprojekt, wird von Hand aus dessen
      Veröffentlichungen installiert, und für neuere pfSense-Fassungen gibt es
      nicht immer eine passende. Wer es nicht hat, bekommt weiterhin nur
      Erreichbarkeit. Der Sammler bleibt stehen: er ist geprüft und kostet
      nichts, solange keine Zugangsdaten hinterlegt sind.
      Bliebe als Weg nur SSH — und der ist bewusst verworfen, weil er einen
      SSH-Client ins Abbild und einen privaten Schlüssel ins Volume brächte.
      Wer pfSense wirklich auswerten will, hat damit zwei ehrliche
      Möglichkeiten: das Paket auftreiben, oder auf OPNsense wechseln, das
      eine Schnittstelle ab Werk hat.
      **Entschieden gegen SSH**, für das Paket `pfSense-pkg-API`: der Weg über
      SSH hätte einen Client im Abbild, einen privaten Schlüssel im Volume und
      das Auswerten von Textausgaben verlangt — der Dienst soll nur lesen und
      sonst nichts können. Mit dem Paket fällt pfSense in dasselbe Muster wie
      alles andere: eine Kopfzeile, feste Pfade, JSON.
      Beide Fassungen des Pakets werden gefunden (v2 mit `X-API-Key` unter
      `/api/v2/…`, v1 mit `Authorization` unter `/api/v1/…`) — eingetragen
      werden muss nur der Zugang.
      Geliefert wird dasselbe wie bei OPNsense, plus drei Dinge, die OPNsense
      hier noch nicht hat: **Gateways** mit Zustand, Latenz und Verlust,
      die **Zustandstabelle** und die **CARP**-Rolle. Ampel: Gateway `down` →
      rot, Zustandstabelle > 90 % → rot; CARP-Rolle und ausstehende
      Aktualisierung bleiben Notizen.
      **Vorbehalt:** die Antwortfelder des Pakets sind nirgends verbindlich
      beschrieben. Jedes Feld kennt deshalb mehrere mögliche Namen, was nicht
      kommt bleibt null, und die Diagnose zeigt zu jedem Aufruf die
      tatsächlichen Feldnamen. Ein Test hält ausdrücklich fest, dass eine
      unbekannte Antwortgestalt zu Strichen führt und nicht zum Absturz —
      nachziehen lässt sich der Sammler dann gegen einen echten Bericht.
- [x] **2.7 OPNsense vervollständigen** — gebaut: **Gateways**
      (`/api/routes/gateway/status`), **Zustandstabelle**
      (`/api/diagnostics/firewall/pf_statistics/state`) und **CARP**
      (`/api/diagnostics/interface/get_vip_status`, ältere Fassung
      `getVipStatus`). Damit liefern beide Firewall-Bauarten dasselbe, unter
      denselben Feldnamen, und die Oberfläche unterscheidet sie nicht mehr.
      Ampel wie bei pfSense: Gateway `down` → rot, Zustandstabelle > 90 % →
      rot und > 80 % → gelb, Verlust ab 2 % → gelb; CARP-Rolle bleibt eine
      Notiz. Drei Eigenheiten stehen im Sammler beschrieben und je in einem
      Test: `status: "none"` heißt bei OPNsense „steht, wird nicht überwacht"
      und nicht „unbekannt"; `~` bei Latenz und Verlust heißt „nicht gemessen"
      und wird zu null statt zu 0; und die Zahl der Zustandstabelle liegt je
      nach Fassung flach oder in einem Unterobjekt, wird also über mehrere
      Ebenen gesucht. **Offen bleiben allein die HAProxy-Backends** — die
      hängen an einem eigenen Plugin.
      **Erledigt davon:** die Schnittstellen. Je Leitung kommen Durchsatz in
      beide Richtungen, Pakete je Sekunde, Fehler, Verwürfe und Kollisionen;
      Verbindungszustand, Beschreibung und MTU aus
      `/api/interfaces/overview/export`, sofern die Fassung ihn kennt. Jede
      Leitung bekommt eine eigene Zeitreihe (`k:"i"`, siehe ARCHITECTURE.md) und
      auf der Systemseite ein eigenes Diagramm. Fehler und Verwürfe werden als
      Stand **und** als Zuwachs seit dem letzten Durchlauf geführt — nur der
      Zuwachs ist eine Nachricht, und eine Ampel machen sie bewusst nicht.

- [x] **2.8 Beide Enden einer VPN-Strecke** — gebaut. Ein Tunnel darf neben
      `peer` ein `peerB` benennen: den Peer, den die *andere* Firewall meldet.
      Der Anlass kam aus dem Betrieb — eine verknüpfte Strecke, und die
      Gegenzeile in der Gegenstellenliste behauptete trotzdem, zu keiner
      Strecke zu gehören. Sie tat es zu Recht: verknüpft war nur ein Ende.
      Für den Zustand zählt jetzt das **frischere** der beiden (WireGuard
      erneuert den Handshake nur bei Verkehr, und die Firewalls werden zu
      verschiedenen Zeitpunkten abgefragt); liegen sie weit auseinander, ist
      das eine Notiz — dieselbe Strecke wäre sich einig.
      Dazu werden **Tunneladressen und Netze gelesen** statt abgeschrieben:
      was eine Firewall als `allowed-ips` meldet, ist die Adresse des anderen
      Endes (/32 bzw. /128) und die Netze dahinter. Beides steht an der
      Strecke und lässt sich im Formular als `probe.ip` bzw. `net` übernehmen
      — angeboten, nicht stillschweigend eingetragen: welches Ende von hier
      aus erreichbar ist, weiß der Betreiber und nicht der Dienst.

- [x] **2.9 Datastores des Backup Servers** — gebaut. Bisher war ein
      Datastore ein Prozentsatz. Jetzt steht je Datastore auch der freie
      Platz (von PBS, nicht aus `total − used` gerechnet — bei ZFS mit
      Reservierungen wäre das falsch), die Gesamtgröße, PBS' eigene
      Schätzung, *wann er voll ist*, sowie die letzte Sicherung, das letzte
      Aufräumen und die letzte Prüfung, je mit Erfolg oder Fehlschlag. „Nie
      geprüft" ist eine Auskunft und steht als solche da. Ohne
      `estimated-full-date` wird nichts hochgerechnet.

- [x] **2.10 Abgelaufene eigensignierte Zertifikate** — erledigt. Sie
      bezeugen keine Herkunft, sondern tragen nur einen Schlüssel; läuft
      eines ab, ändert sich für den Betrieb nichts. Eine rote Ampel dafür ist
      genau die Meldung, die man zu übergehen lernt — und mit ihr die
      nächste, die zählt. Sie bekommen deshalb keine (`tls_selfsigned_ignore`,
      Vorgabe `true`), stehen aber weiter in der Zertifikatsliste, dort als
      „nicht bewertet". Einzelne Systeme: `tls_ignore: true`.

- [x] **2.11 Fassung einer OPNsense ohne anstehendes Update** — erledigt.
      `firmware/status` nennt `product_version` nur, wenn es zu den
      Aktualisierungen etwas zu sagen gibt; auf einem gepflegten Gerät fehlte
      die Fassung deshalb, auf einem vernachlässigten stand sie da. Gefragt
      wird jetzt der Reihe nach: `firmware/status`, `firmware/info`, zuletzt
      die Zeile aus `system_information.versions`.

- [x] **2.12 Sicherungsaufträge aus Proxmox VE** — gebaut. `/cluster/backup`
      sagt, was eingerichtet ist (Zeitplan, Ziel, Umfang, nächster Lauf), die
      `vzdump`-Aufgaben des Knotens sagen, was davon gelaufen ist. Die drei
      Zeitpunkte stehen getrennt — letzter Lauf mit Ausgang, letzter
      erfolgreicher, letzter fehlgeschlagener —, weil sie drei verschiedene
      Fragen beantworten. Zugeordnet wird ein Lauf einem Auftrag nur, wenn die
      Aufgabe dessen Kennung trägt; sonst gelten die Läufe des Knotens, und die
      Zeile schreibt „vom Knoten" dazu. Ampel am **letzten** Lauf: fehlgeschlagen
      rot, `WARNINGS` gelb, nie gelaufen eine Notiz. **Berichtigt:** die Aufgabe
      trägt die Nummer des Gastes, nie die Kennung des Auftrags; bis dahin galt
      für jeden Auftrag der letzte Lauf des Knotens, und ein Fehlschlag war grün,
      sobald ein anderer Auftrag glückte. Damit ist das letzte
      Beispiel aus der Ansicht *Speicher & Sicherung* verschwunden.

- [x] **2.13 Kurzlage für unterwegs** — gebaut. Eine Ansicht, die in einem
      Wort sagt, ob etwas anliegt, und auf einem Telefon ohne Zoom lesbar
      ist; ohne Ansicht in der Adresse ist sie auf schmalen Schirmen die
      Startseite. Der Befund ist eine reine Funktion des Zustands und kennt
      vier Ausgänge — „kein Stand", „Stand unklar", „nichts überwacht",
      und erst dann eine Aussage über die Lage. Eine quittierte Störung
      macht die Fläche nicht grün. Darunter steht, worüber das Grün
      schweigt: Systeme ohne Zugangsdaten, ausgenommene Systeme,
      abgeschaltetes oder übersprungenes ICMP.

---

## 3. Alarmierung — Push-Kanäle und Totmannschalter — **erledigt**

[`server/src/alarm.js`](server/src/alarm.js), angestoßen nach jedem Durchlauf.
Ab Werk aus; einzurichten unter *Verwaltung → Benachrichtigung*, mit Test-Knopf.

- **ntfy** meldet neue Störungen ab der eingestellten Schwere, Verschlechterung
  und Entwarnung und wiederholt, solange niemand quittiert.
- **Totmannschalter:** ein GET je Minute auf eine fremde Healthcheck-Adresse,
  aber nur, solange Prüfläufe wirklich zu Ende kommen.
- Gearbeitet wird mit einem Abgleich statt mit Ereignissen: gemerkt wird, was
  *zugestellt* ist (`alarm-stand.json`). Deshalb wiederholt ein Neustart nichts,
  und was nicht hinausging, ist beim nächsten Mal noch fällig.
- Kommt nichts an, steht das als Streifen über jeder Ansicht.

**Offen:** weitere Kanäle (Telegram, E-Mail) und Ruhezeiten nach Tageszeit. Für
eine Nacht ohne Telefon genügt vorerst die Ruhezeit in der ntfy-App.

---

## 4. Zeitreihen und eine Detailseite je System — **erledigt**

**Was daraus geworden ist.** Eine eigene, sehr kleine Ablage
([`server/src/verlauf.js`](server/src/verlauf.js)): eine Datei je Tag im Volume
(`/data/verlauf/2026-08-21.jsonl`), eine Zeile je Messpunkt als JSON, ein Punkt
je Minute und Gegenstand, 30 Tage lang. Angehängt wird ohne Sperre; ein
abgeschnittener Schreibvorgang kostet eine Zeile, nicht die Datei. Innerhalb
eines Taktes bleiben Mittel-, Kleinst- und Größtwert erhalten, und die
schlechteste Ampel gewinnt — ein Aussetzer von zwanzig Sekunden verschwindet
nicht im Mittelwert.

Ein Klick auf ein System führt auf `#/system/<kennung>`: Verlauf über 24 h, 7
oder 30 Tage (Antwortzeit mit Spannweite, CPU, RAM, Speicher, Durchsatz, dazu
ein Ampelband), darunter Stammdaten, Prüfungen, Zertifikat, Auslastung, offene
Meldungen und die Diagnose. Der Inspector für Systeme ist damit entfallen —
zwei Darstellungen desselben Gegenstands driften auseinander. Wo nichts
gemessen wurde, ist die Linie **unterbrochen**, nicht durchgezogen.

Abrufbar auch ohne Oberfläche: `GET /api/verlauf/<kennung>?tage=7`. Takt und
Aufbewahrung stehen als `verlauf_takt` / `verlauf_tage` in den Schwellwerten;
was tatsächlich auf der Platte liegt — und ob zuletzt geschrieben werden
konnte — steht unter *Einstellungen → Dieser Dienst*.

**Offen geblieben:** VictoriaMetrics (die Architektur sieht sie vor; das
Zeilenformat ist so gewählt, dass sie sich daraus befüllen ließe) und ein
Vergleich zweier Zeiträume nebeneinander.

---

## 5. Alarm-Postfach (Stufe 4)

**Warum.** smartd, ACME-Clients, vzdump-Berichte und Herstellergeräte melden
verlässlich per SMTP und sonst gar nicht. Ohne diesen Kanal bleibt ein Teil der
Anlage stumm, und zwar der Teil, der am ehesten kaputtgeht: die Platten.

**Wo.** Neu (IMAP IDLE + Regelliste), Ereignisse in dasselbe Modell wie die
Abfragen. Die Ansicht *Post* erklärt den Weg bereits und zeigt ein Beispiel.

**Fertig, wenn.** Eine eingehende Mail wird gegen eine geordnete Regelliste
geprüft und erzeugt ein Ereignis; **was keine Regel trifft, wird nicht
verworfen**, sondern als „ohne Regel" sichtbar — samt Schaltfläche, aus genau
dieser Nachricht eine Regel zu machen.

---

## 6. Wartungsfenster — **erledigt**

[`server/src/wartung.js`](server/src/wartung.js), gepflegt unter *Verwaltung →
Wartung*, abgelegt als `wartung:` im Bestand. Einmalig oder wöchentlich, für
Systeme, Tunnel, Standorte (samt ihren Tunneln) oder alle Systeme eines Typs. Im
Fenster wird weiter gemessen; es entsteht nur keine neue Störung, und niemand
wird geweckt. Umstellung der Uhr und Fenster über Mitternacht sind geprüft.

**Offen:** frei benannte Gruppen. „Mehrere Ziele in einem Fenster" und „alle eines
Typs" decken ab, was bisher gebraucht wurde.

---

## Kleinkram aus dem Betrieb

- [x] **Herzschlag im Ereignisstrom.** War schon gebaut (25 s) und nur hier
      noch offen. Der Takt steht jetzt auf 20 s, und ein Test liest den Strom
      und wartet auf zwei Schläge.
- [x] **Prüfziel zeigen.** An jeder geglückten Prüfung steht die Adresse, die
      geantwortet hat — am System wie am Tunnel. `ziel` gab es bisher nur, wenn
      der zweite Versuch trug; jetzt immer.
- [x] **Doppelte Fehlermeldung zusammenfassen.** „tcp+tls/443 Verbindung
      abgewiesen": gruppiert nach Port und Grund (`ausfallText`). Verschiedene
      Gründe am selben Port bleiben getrennt.
- [x] **Prüfungen je System nebeneinander laufen lassen.** Ein totes System
      kostet noch das längste Zeitlimit, nicht mehr die Summe.
- [x] **Standortkürzel ohne Eintrag.** Der Dienst schickt `shortAbgeleitet` mit;
      die Oberfläche hängt überall einen Stern an und sagt am Zeiger, warum. Ins
      Formular kommt das abgeleitete Kürzel nicht mehr — das nächste Speichern
      hätte es als gepflegt festgeschrieben.
- [x] **Zugangsdaten sichern.** Bleiben außen vor, und das steht jetzt im Reiter
      *Sicherung* in einer eigenen Tafel statt in einem Nebensatz. Eine
      verschlüsselte Mitnahme bräuchte ein Passwort, das jemand aufheben muss —
      `secrets.json` von Hand an einen sicheren Ort zu legen ist dasselbe ohne
      den Umweg.
- [x] **Testzahl im README.** Stand an zwei Stellen als Zahl und veraltete bei
      jedem Zulauf. Jetzt steht der Satz ohne Zahl.
- [x] **Fehler beim Zusammenbauen des Zustands sind unsichtbar.** `/api/version`
      trägt `zustand: { fehler, zuletzt, gestoert }`, im Protokoll steht eine
      Zeile je Ursache. Dabei aufgefallen und mitbehoben: scheiterte der Zustand
      beim Öffnen von `/api/stream`, war der Antwortkopf schon weg — der Versuch,
      noch einen Fehler zu schreiben, beendete den ganzen Dienst.
- [x] **Ein Zeichenfehler in einer Ansicht hinterlässt eine leere Seite.** Jeder
      Teil der Seite zeichnet für sich (`sicher`); wirft einer, steht dort eine
      rote Kachel mit dem Grund, und der Rest bleibt bedienbar.

---

## Fragen, die vor dem Bauen entschieden gehören

- **Datenbank — ja, aber wofür?** Der Bestand bleibt YAML: klein, selten
  geändert, von Hand lesbar, mit `cp` zu retten. Zeitreihen sind der Fall, der
  eine echte Ablage verdient (Punkt 4). Beides zu vermischen macht die
  Konfiguration schwerer zu retten, ohne die Messreihe besser zu machen.
- **Zweiter Leitstand.** Die Architektur nennt einen kalten Zwilling auf
  `pve-rz-01`. Der Erste alarmiert inzwischen, und fällt er ganz aus, sagt es
  der Totmannschalter. Offen ist, ob das genügt — und wie ein Zweiter erfährt,
  dass er übernehmen soll, ohne dass beide dieselbe Störung melden.
- **Wie weit darf der Leitstand eingreifen?** Heute liest er ausschließlich.
  Steuerbefehle (Dienst neu starten, Tunnel neu aushandeln) sind vorgesehen,
  aber nur über einen getrennten, ausdrücklich freigeschalteten Pfad. Diese
  Grenze sollte man bewusst überschreiten, nicht nebenbei.
