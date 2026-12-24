# Leitstand

Zentrale Schaltstelle für ein verteiltes Heimnetz: Startseite, Ampelwand und
Störungsübersicht in einem Werkzeug.

Der Leitstand ist ein laufender Dienst (`server/`) mit eigener Oberfläche
(`ui/`): er prüft Erreichbarkeit, Antwortzeiten, Zertifikate und VPN-Tunnel,
liest Proxmox über die API aus und wird vollständig in der Oberfläche gepflegt —
Standorte, Systeme, Tunnel, Startseite, Schwellwerte. Kein Build, eine einzige
Abhängigkeit.

**Alles, was angezeigt wird, ist gemessen.** Es gibt keinen Beispielbestand mehr,
auf den die Oberfläche zurückfällt: antwortet der Dienst nicht, sagt sie das und
zeigt nichts. Nur die Bereiche, die noch gar nicht angebunden sind
(Alarm-Postfach, HAProxy, Road-Warrior), zeigen
je *ein* ausdrücklich als **Beispiel** gekennzeichnetes Muster — damit sichtbar
bleibt, was dort einmal stehen wird.

## Loslegen

```bash
cd server
npm install
npm start                     # http://localhost:8080
```

Mitgeliefert wird ein **Beispielbestand**: je ein System pro Typ, ein Tunnel,
zwei Standorte, eine Startseite. Die Adressen zeigen ins Leere — bis sie ersetzt
sind, stehen diese Systeme auf Rot. Das ist gewollt: eine Überwachung, die für
ein nicht vorhandenes Gerät Grün zeigt, wäre wertlos. Einzig `leitstand`
(127.0.0.1:8080) trifft zu — das ist der Dienst selbst und damit die einzige
grüne Ampel beim ersten Start.

Erster Schritt: unter **Verwaltung** die Beispiele löschen oder auf die eigenen
Adressen ziehen.

Eigener Bestand an anderer Stelle:

```bash
LEITSTAND_INVENTORY=/pfad/zu/inventory.yaml PORT=8080 node src/server.js
```

## Als Stack in Portainer

**Portainer → Stacks → Add stack → Web editor**, den Inhalt von
[`docker-compose.yml`](docker-compose.yml) hineinkopieren, *Deploy the stack*.
Fertig — es wird nichts gebaut, das Abbild kommt aus der GitHub Container
Registry und enthält Dienst und Oberfläche.

### Einstellen

Alle Stellschrauben des Stacks stehen in [`.env`](.env) neben der Compose-Datei:

| Wert | Vorgabe | wofür |
|---|---|---|
| `LEITSTAND_IMAGE` | `ghcr.io/dukynuky/leitstand:main` | für einen festen Stand einen `sha-`Tag eintragen |
| `LEITSTAND_PORT` | `8080` | Port auf dem Docker-Wirt |
| `LEITSTAND_BIND` | leer (alle Adressen) | z. B. `127.0.0.1`, wenn ein Reverse Proxy davor liegt |
| `LEITSTAND_DATA` | `leitstand-data` | benanntes Volume — oder ein Pfad wie `/srv/leitstand/data` |
| `LEITSTAND_ARCHIV` | `14` | wie viele Tagesauszüge des Bestands aufgehoben werden; `0` schaltet sie ab |
| `TZ` | `Europe/Berlin` | Zeitzone für Zeitstempel |
| `LEITSTAND_RESTART` | `unless-stopped` | Neustartverhalten |

Ohne `.env` greifen dieselben Vorgaben; in Portainer lassen sich die Werte auch
im Formular unter *Environment variables* setzen, das gewinnt gegenüber der Datei.

**Zugangsdaten gehören nicht in die `.env`.** API-Token werden in der Oberfläche
unter *Verwaltung* hinterlegt und landen in `secrets.json` im Volume, mit
Rechten `0600`. Ein Test wacht darüber, dass in der `.env` nichts steht, was
nach einem Geheimnis aussieht.

Abfrageintervall, Zeitlimits und Schwellwerte stehen bewusst **nicht** in der
`.env`, sondern in `inventory.yaml` und damit in der Oberfläche unter
*Verwaltung → Schwellwerte*. Zwei Quellen für denselben Wert wären der sichere
Weg in Verwirrung — eine Änderung in der Oberfläche sähe folgenlos aus.

Beim ersten Start ist das Volume leer. Der Leitstand legt dann selbst einen
Bestand an — die im Abbild mitgelieferte **Beispielvorlage** — und läuft sofort.
Erwartungsgemäß steht dann fast alles auf Rot: die Beispieladressen gibt es im
eigenen Netz nicht. Unter *Verwaltung* werden sie gelöscht oder auf die echten
Geräte gezogen. Im Volume liegen danach:

```
/data/inventory.yaml       Bestand   (Sicherung als inventory.yaml.bak)
/data/secrets.json         Zugangsdaten, Rechte 0600
/data/zugang.json          Anmeldung: abgeleitetes Passwort und Sitzungen, Rechte 0600
/data/incidents.json       Störungen, Quittierungen und Stummschaltungen, überlebt Neustarts
/data/alarm.json           Benachrichtigung: Server, Thema, Token, Healthcheck — Rechte 0600
/data/alarm-stand.json     was schon gemeldet wurde, damit ein Neustart nichts wiederholt
/data/archiv/              ein Auszug des Bestands je Tag, an dem er sich geändert hat
/data/verlauf/             Zeitreihen: eine Datei je Tag, eine Zeile je Messpunkt
```

Die Auszüge legt der Dienst selbst an — beim Start und nach jeder Änderung,
höchstens einen je Tag. Wie viele bleiben, sagt `LEITSTAND_ARCHIV` (Vorgabe 14,
`0` schaltet das Archiv ab). Ansehen und zurückholen lässt sich das alles unter
*Verwaltung → Sicherung*: dort steht zu jedem Stand, **was darin steht**, bevor
man ihn einsetzt — und Zurückholen legt den bisherigen Stand zugleich als
`.bak` ab, sodass auch der Griff daneben umkehrbar bleibt.

**Zugangsdaten sind nicht Teil dieser Stände.** `secrets.json` liegt
unverschlüsselt im Volume und wird mit Absicht nicht mitkopiert. Wer das ganze
Volume verlieren kann, sichert diese Datei selbst, an einem Ort, der dafür taugt.

**Dieses Volume ist der ganze Bestand.** Hängt nach einem Redeploy ein anderes
auf `/data` — anderer Stapelname, geänderter `LEITSTAND_DATA`, versehentlich
entferntes Volume —, dann legt der Dienst dort einen neuen Bestand an und
startet, als wäre er frisch aufgesetzt. Damit das nicht wie ein Datenverlust
aussieht, ohne einer zu sein (und umgekehrt), steht in der Oberfläche über
einem leeren Bestand, **aus welcher Datei** gelesen wird und ob der Dienst sie
**selbst angelegt** hat. Steht dort die Warnung, ist der alte Bestand nicht weg
— er liegt im alten Volume:

```bash
docker inspect leitstand --format '{{json .Mounts}}'   # was hängt auf /data?
docker volume ls | grep -i leitstand                   # gibt es zwei?
docker exec leitstand ls -la /data                     # und was liegt drin?
```

**Das Abbild ist privat**, solange es das Repository ist. Zwei Wege:

- *Bequem:* auf GitHub unter **Packages → leitstand → Package settings →
  Change visibility** auf öffentlich stellen. Das Repository bleibt privat, nur
  das Abbild wird ziehbar. Danach genügt Kopieren und Einsetzen.
- *Geschlossen:* in Portainer unter **Registries** einmalig `ghcr.io`
  hinterlegen — Benutzername ist der GitHub-Name, Passwort ein Token mit
  `read:packages`.

Lieber selbst bauen? **Stacks → Add stack → Repository**, URL des Repositorys,
Compose-Pfad `docker-compose.yml`, und darin `image:` durch die beiden
auskommentierten `build:`-Zeilen ersetzen.

### Anmeldung

**Ansehen darf den Stand jeder, der den Dienst erreicht; ändern nur, wer
angemeldet ist.** Das gilt für alles unter *Verwaltung* und ebenso fürs
Quittieren, Stummschalten und „Jetzt prüfen". Offen lesbar bleiben damit auch
Adressen, Systemnamen und Störungen — wer das nicht möchte, stellt einen
Reverse Proxy mit eigener Anmeldung davor.

Beim ersten Start erzeugt der Dienst ein Passwort und schreibt es genau einmal
ins Protokoll:

```bash
docker logs leitstand 2>&1 | grep Passwort
docker exec leitstand node src/cli.js passwort      # vergessen? erzeugt ein neues
```

Ändern lässt es sich unter *Verwaltung → Passwort ändern*. Eine Anmeldung gilt
30 Tage und übersteht Neustarts; ein neues Passwort beendet alle anderen.
Hinter einem Reverse Proxy muss `Host` oder `X-Forwarded-Host` den Namen aus der
Adresszeile tragen, sonst werden Änderungen als fremder Aufruf abgewiesen (403).

Skripte melden sich genauso an:

```bash
curl -c keks -H 'content-type: application/json' -d '{"passwort":"…"}' http://leitstand:8080/api/anmeldung
curl -b keks -X POST http://leitstand:8080/api/admin/check
```

### ICMP im Container

Alpine erlaubt unprivilegiertes `ping` nur mit der Fähigkeit `NET_RAW`, die in
der Compose-Datei bereits gesetzt ist. Fehlt sie, überspringt der Prober ICMP
und prüft nur TCP — für Weboberflächen reicht das, für reine Ping-Ziele nicht.
Sollen Geräte im eigenen Netz direkt erreicht werden, ist `network_mode: host`
oft der einfachere Weg; die Portfreigabe entfällt dann.

### Ohne Portainer

```bash
docker compose up -d          # aus der Wurzel des Repositorys
```

## Was Stufe 1 kann

| | |
|---|---|
| **Erreichbarkeit** | ICMP, TCP-Port, HTTP-Status — alle 15 s, drei Fehlschläge bis Rot; Port- und TLS-Prüfung fragen die IP **und** den Namen aus der Oberflächen-Adresse, damit ein System hinter einem Reverse Proxy nicht als Teilausfall gilt |
| **DNS über UDP/53** | eine echte Auflösung, kein Portklopfen — ohne Zugangsdaten. Jeder AdGuard bekommt sie von Haus aus, und ihr Ausfall gilt als Störung, nicht als Teilausfall neben einem grünen Port. Antwortet er nur über TCP, steht genau das im Befund: dann ist nicht der Dienst weg, sondern UDP/53 zu |
| **TeamSpeak über UDP** | der Handschlag, mit dem jeder Client anfängt (`Init1`), statt eines Pakets ins Dunkle: bei UDP beweist ein ausbleibendes Paket nichts — kein Server, ein schweigender Server und eine Firewall sehen gleich aus. Geantwortet hat er oder nicht, und hört auf dem Port gar nichts zu, sagt die Meldung auch das (ICMP „Port unreachable“). Ab Werk 9987, jeder andere Port per `ts3:19987` |
| **Antwortzeiten** | Sparkline in der Tabelle für die letzte halbe Stunde — und ein **Verlauf über Tage** auf der Seite jedes Systems, der einen Neustart übersteht |
| **Zeitreihen** | ein Punkt je Minute und Gegenstand auf der Platte (Antwortzeit mit Spannweite, CPU, RAM, Speicher, Durchsatz, Ampel), 30 Tage lang, als lesbares JSON je Zeile — **je Firewall-Schnittstelle eine eigene Reihe** |
| **Zertifikate** | Restlaufzeit aller TLS-Ziele, Warnung ab 30 Tagen, Rot ab 14. **Eigensignierte bekommen keine Ampel** — sie bezeugen keine Herkunft, und ihr Ablauf ändert für den Betrieb nichts; sie stehen weiter in der Liste, dort als „nicht bewertet". Umstellbar, auch je System |
| **VPN-Tunnel** | Messung **durch** den Tunnel auf die Gegenstelle — ohne jeden Zugang; dazu, wo hinterlegt, der WireGuard-Handshake **beider Enden**: jede Firewall meldet die andere Seite, und erst mit beiden stimmt die Zuordnung in beide Richtungen. Transfernetz und Gegenstelle werden aus den erlaubten Netzen der Peers **gelesen** statt abgeschrieben. Die Karte zeigt auch Strecken **zwischen Nebenstandorten**, nicht nur die zum Hauptstandort |
| **Proxmox VE** | CPU, RAM, Speicher je Storage, VMs/LXC, Cluster-Quorum, Version — dazu je Knoten Kernel, `pve-manager`-Fassung, Kerne und Modell, Last und **ausstehende Paketaktualisierungen mit Paketnamen**, und **jeder Gast einzeln** mit Zustand und Auslastung. Alles in einer eigenen Ansicht *Virtualisierung* |
| **Sicherungsaufträge** | die in Proxmox VE eingerichteten `vzdump`-Aufträge je Knoten: Zeitplan, Ziel, Umfang, nächster Lauf — und **ob und wann sie gelaufen sind**: letzter Lauf mit Ausgang, letzter erfolgreicher, letzter fehlgeschlagener, jeder in eigener Spalte. Bewertet wird der *letzte* Lauf; ein überstandener Fehlschlag bleibt sichtbar, ohne zu alarmieren. Der **Umfang nennt die Gäste beim Namen** — der Auftrag kennt nur Nummern, die Namen stehen in der Bestandsliste des Knotens. Hat ein Auftrag in Proxmox keinen Kommentar, hat er hier keinen Namen: die Kennung `backup-0011aabb-ccdd` ist keine Bezeichnung, und sie als eine auszugeben hilft niemandem |
| **Proxmox BS** | **jeder Datastore einzeln**: Belegung, freier Platz und Gesamtgröße, die Schätzung von PBS selbst, *wann er voll ist*, dazu die letzte Sicherung, das letzte Aufräumen (GC) und die letzte Prüfung (Verify) — samt Kommentar und Wartungsmodus. Fehlgeschlagene Aufträge der letzten 24 Stunden bleiben die rote Ampel |
| **Proxmox MG** | Durchsatz der letzten 24 h (ein/aus, Spam mit Anteil, Viren **getrennt nach Richtung**, vor der Annahme Abgewiesene nach RBL/Pregreet/SPF/Greylist, Ø Bearbeitungszeit, Menge) · **Warteschlange je Queue mit Altersverteilung** — ob Mail hängt, beantwortet erst das Alter, nicht die Menge · Umfang der Quarantäne · **Stand der Virensignaturen** (der stillste aller Ausfälle: freshclam kommt nicht mehr durch, ClamAV scannt weiter gegen vorgestern) · **die Dienste, die filtern und zustellen** · Verkehr je Domäne und die Virenfunde mit Namen · Auslastung, Laufzeit, Paketstand, Abgleich im Verbund. Eigene Ansicht *Mail*, geteilt mit Mailcow. **Anmeldung mit Benutzer und Passwort, nicht mit einem Token** — siehe unten |
| **OPNsense** | Fassung und offene Aktualisierungen, Laufzeit und Last, Arbeitsspeicher, Platte, WireGuard-Peers mit Handshake-Alter · **die Adressen nach außen**: je Anschluss die eigene und jeder **IP-Alias** auf derselben Schnittstelle, CARP-Adressen als solche gekennzeichnet — als Anschluss nach außen gilt, woran ein Gateway hängt, nicht was „WAN" heißt · **jede Schnittstelle einzeln**: Durchsatz ↓/↑, Pakete/s, übertragene Menge, Fehler und Verwürfe (Stand und Zuwachs), Verbindungszustand und MTU, mit Verlauf über Tage je Leitung · **Gateways** mit Zustand, Latenz und Verlust — die Meldung, die von außen niemand sieht, weil die Firewall dabei tadellos antwortet · **Zustandstabelle** und **CARP**-Rolle |
| **pfSense** | dasselbe — **aber nur mit dem Fremdpaket `pfSense-pkg-API`**. Das steht nicht im Paketverzeichnis von pfSense und ist für neuere Fassungen nicht immer zu haben; ohne es bleibt es bei Erreichbarkeit, Antwortzeit und Zertifikat. Der Sammler ist gebaut und geprüft und wartet darauf, dass das Paket da ist |
| **AdGuard Home** | Anfragen und Blockanteil über das eingestellte Statistikfenster, Ø Bearbeitungszeit, Filterlisten und Regelzahl — und vor allem, **ob der Schutz überhaupt an ist** und **ob er über UDP/53 wirklich auflöst** |
| **Mailcow** | Container einzeln mit Zustand und Abbild · **Warteschlange mit dem Grund, warum eine Mail liegt** (`Connection timed out`, `mailbox full`) — das gibt kein anderes der angebundenen Systeme her · Platz der Postfachablage, ohne den Dovecot nichts mehr annimmt · Domänen mit Postfächern, Nachrichten und Belegung · **die vollsten Postfächer mit Namen**: ein volles Postfach weist Mail ab, während der Dienst tadellos läuft · rspamd (geprüft, Spam, Ham, Aktionen) mit dem Zeitraum, für den die Zahlen gelten · Umfang der Quarantäne, gesperrte Adressen, Auslastung des Wirts |
| **Portainer** | Umgebungen erreichbar/gesamt, Stacks, Container laufend/gestoppt, `unhealthy`, Neustartschleifen und Exit 137 (Speichergrenze) — mit dem **Namen** des Containers, der klemmt |
| **UniFi Controller** | **jeder Access Point einzeln**: gemeldeter Zustand, Clients, Uplink (auch, wenn er über Funk läuft), Fassung, Laufzeit — dazu Switches und Gateways derselben Site · **Kanalbelegung je Funkband** (eigener *und* fremder Verkehr), die Zahl, die ein langsames WLAN erklärt, während jede Ampel grün steht · **„isoliert"**: der AP funkt weiter, hat aber keinen Uplink mehr — seine Clients sind verbunden und kommen nirgendwohin. Ein AP mit Strom antwortet auf Ping, auch wenn er sich beim Controller längst abgemeldet hat; genau deshalb steht hier sein gemeldeter Zustand und nicht seine Erreichbarkeit. **Die Clientliste wird nicht gelesen, nur gezählt** — eine Überwachung ist kein Anwesenheitsprotokoll |
| **Kurzlage** | eine Seite für die Frage, mit der man das Werkzeug aufmacht: passt alles? Eine große Fläche mit einem Wort, darunter was ansteht, vier Zahlen — und **worüber das Grün schweigt**: Systeme ohne Zugangsdaten, ausgenommene Systeme, abgeschaltetes ICMP. Auf einem Telefon die Startseite, auf einem Schirm eine ruhige Karte. Ein hängender Zustandsstrom oder eine quittierte Störung machen sie **nicht** grün |
| **Sortierbare Spalten** | jede Tabelle, jede Spalte — nach Menge, Zeit, Prozent oder Zeitpunkt, wie sie dasteht; ein Klick auf die Ampelspalte sortiert nach Dringlichkeit. Ein Strich bleibt in beiden Richtungen hinten: er ist keine Null. Der dritte Klick stellt die Ordnung der Ansicht wieder her |
| **Störungen** | Bündelung gleicher Ursachen, Quittieren, Stummschalten |
| **Standort-Bündelung** | Ist ein ganzer Standort still, gibt es **eine** Meldung statt zwölf |
| **Startseite** | Kacheln tragen die Ampel des verknüpften Systems; ein Lesezeichen ohne System kann auf Wunsch selbst geprüft werden — ein GET je Minute, Ampel ohne Störung |
| **Schwellwerte je System** | Belegungsgrenzen gelten global — und dürfen an einem einzelnen System abweichen. Für den Host, der bekanntermaßen bei 93 % läuft, weil es nicht anders geht |
| **WAN-Adresse gelesen statt getippt** | Am Standort stand sie bisher so, wie sie jemand einmal eingetragen hat — bei einem Anschluss, der sich täglich eine neue holt, nach 24 Stunden eine Zahl ohne Bedeutung. Jetzt liest die Firewall sie selbst, und **beides steht nebeneinander**: läuft das Eingetragene vom Gemessenen weg, sagt die Oberfläche es. Eine private Adresse am WAN wird als solche gekennzeichnet — dahinter hängt ein Modem-Router, der die eigentliche trägt
| **Prüfungen zum Anhaken** | Was an einem System geprüft wird, steht sonst aus IP und Adresse geraten fest — ICMP, der Port der Oberfläche, bei https das Zertifikat. Für Proxmox stimmt das, für ein **sonstiges** Gerät selten: ein Switch, der nur SSH spricht, leuchtet für immer gelb wegen eines nie vorhandenen Ports. Unter *Verwaltung → System bearbeiten* lässt sich die Liste deshalb selbst zusammenklicken — ICMP, HTTP, HTTPS, Zertifikat, SSH, DNS, TeamSpeak, SMTP, IMAP, RDP, SMB, Drucker, Datenbanken, dazu ein Feld für alles Übrige: eine nackte Zahl ist ein TCP-Port, mit einem Verfahren davor geht auch `ts3:19987` für einen Dienst auf einem eigenen Port. **Eine Zeile ist genau eine Prüfung**, auch das Zertifikat: eine Liste, die beim Anzeigen etwas hinzuerfindet, schreibt es beim nächsten Speichern in die Datei. Was mehr trägt als Art und Port (ein eigener `servername`, eine eigene DNS-Abfrage) bleibt unangetastet stehen |
| **Verwaltung** | Standorte, Systeme, Tunnel, Startseite und Schwellwerte in der Oberfläche pflegen |

Alles andere (TrueNAS, Home Assistant) wird bisher nur auf
Erreichbarkeit geprüft. Die Oberfläche zeigt für
noch unbekannte Kennzahlen einen Strich — **nie einen erfundenen Wert.**

**Was als Nächstes ansteht, steht in [TODO.md](TODO.md)** — je Punkt mit Grund,
Einstieg und dem, woran man erkennt, dass er fertig ist.

## Geweckt werden

Ab Werk ist der Leitstand ein Bildschirm: wer nicht hinsieht, erfährt nichts, und
nach außen geht kein einziger Aufruf. Unter **Verwaltung → Benachrichtigung**
wird daraus ein Wecker. Beide Wege sind unabhängig voneinander:

**ntfy** — Server und Thema eintragen, bei geschütztem Thema ein Token, dann
*Test senden*. Gemeldet werden neue Störungen ab der gewählten Schwere, eine
Verschlechterung und die Entwarnung.

- Wiederholt wird nach vier Stunden (einstellbar, `0` = nie), solange niemand
  **quittiert**. **Stummgeschaltet** heißt: gar nichts, auch keine Entwarnung;
  hält die Störung danach an, wird sie dann gemeldet.
- Entwarnung gibt es erst nach einer Minute ohne Rückfall. Ein System, das alle
  paar Runden wegbricht, ist eine Störung und nicht zwanzig.
- Fällt viel auf einmal aus, kommt **eine** Nachricht. Nach fünf Nachrichten in
  kurzer Folge höchstens eine alle zwei Minuten — mit allem, was sich bis dahin
  gesammelt hat.
- Kommt eine Meldung nicht an, wird sie nachgeholt, und über jeder Ansicht steht
  ein roter Streifen mit dem Grund.

Auf einem offenen Server wie `ntfy.sh` kann jeder mitlesen, der das Thema kennt.
In den Nachrichten stehen Systemnamen und Fehlertexte: also ein langes,
zufälliges Thema wählen oder einen eigenen Server mit Token nehmen.

**Totmannschalter** — die Adresse eines Healthchecks *außerhalb* des eigenen
Netzes (Healthchecks.io und Verwandte; dort Takt eine Minute, Nachfrist etwa
fünf). Der Leitstand ruft sie jede Minute auf, solange seine Prüfläufe zu Ende
kommen. Bleibt der Ruf aus, meldet sich der fremde Dienst — das ist der einzige
Weg, auf dem auffällt, dass der Leitstand selbst, sein Wirt oder der Anschluss
ausgefallen ist.

Das Token geht nur an den Server, für den es eingetragen wurde: ändert sich
dessen Adresse, muss es neu eingegeben werden.

### Wartungsfenster

Ein geplanter Neustart soll niemanden wecken. Unter **Verwaltung → Wartung**
lassen sich Fenster anlegen, einmalig oder wiederkehrend, für einzelne Systeme
und Tunnel, für einen Standort oder für alle Systeme eines Typs. Im Fenster wird
weiter gemessen und angezeigt — es entsteht nur keine *neue* Störung. Was vorher
offen war, bleibt offen; was danach noch gestört ist, wird dann gemeldet.

Im Bestand sieht das so aus und lässt sich auch von Hand schreiben:

```yaml
wartung:
  - id: w1
    name: Updates Proxmox
    tage: [so]              # Tag des Beginns; ohne Angabe täglich
    zeit: 03:00             # Ortszeit des Dienstes (TZ)
    dauer: 120              # Minuten, auch über Mitternacht
    typen: [pve, pbs]       # und/oder systeme: [...], standorte: [...]
  - id: w2
    name: Umzug RZ
    datum: 2026-12-27       # einmalig statt tage
    zeit: 22:00
    dauer: 600
    standorte: [rz]
```

## Welche Fassung läuft gerade?

Bei automatischem Redeploy ist das die Frage, die man am häufigsten hat: Portainer
hat neu ausgerollt — sehe ich schon den neuen Stand oder noch den alten?

**Unten links in der Leiste** steht dauerhaft die laufende Fassung, etwa
`● 9f3c1d2 · 20.08. 07:44`. Überfahren zeigt die Langfassung mit Zweig,
Commit-Zeitpunkt und Bauzeitpunkt; ein Klick führt zu *Einstellungen → Dieser Dienst*.
Das Zeichen davor nennt die Herkunft:

| | |
|---|---|
| `●` | aus dem Abbild — Commit und Bauzeitpunkt sind eingebrannt |
| `◆` | aus dem Arbeitsbaum — `npm start` beim Entwickeln, gelesen aus `.git` |
| `◇` | Dateistand — selbst gebaut ohne Bauparameter, nur der Zeitpunkt ist bekannt |
| `○` | unbekannt — es wird nichts behauptet |
| `▲` | **der Dienst ist inzwischen ein anderer als diese Seite** |

Genau dafür ist das gedacht: Die Oberfläche merkt sich beim Laden, welcher Stand
antwortet, und vergleicht das mit jeder Antwort. Rollt Portainer neu aus, läuft im
Browser weiterhin das alte JavaScript — dann erscheint oben ein Streifen
*„Neue Fassung ausgerollt … Neu laden"*. Nicht automatisch, damit niemand ein
offenes Formular unter den Händen verliert.

Nennt das Abbild keine Fassung, greift der Startzeitpunkt des Prozesses: nach
einem Redeploy ist er in jedem Fall ein anderer, und die Meldung lautet dann
ehrlich *„Der Dienst wurde neu gestartet"*.

Zum Nachsehen ohne Oberfläche:

```bash
curl -s http://leitstand:8080/api/version
{"version":"0.1.0","commit":"9f3c1d2…","shortCommit":"9f3c1d2","branch":"main",
 "committed":"2026-08-20T05:40:00Z","built":"2026-08-20T05:44:12Z",
 "source":"abbild","started":"2026-08-20T05:47:29Z","uptimeSeconds":312,
 "zustand":{"fehler":0,"zuletzt":null,"gestoert":false}}
```

`zustand` zählt, wie oft sich `/api/state` seit dem Start nicht zusammenbauen
ließ. Der Healthcheck bleibt davon unberührt — ein Anzeigefehler soll keine
Neustartschleife auslösen —, der Grund steht im Protokoll.

Die Angaben kommen aus Bauparametern, die
[`.github/workflows/image.yml`](.github/workflows/image.yml) beim Bauen setzt.
Wer das Abbild **selbst** baut, kann sie mitgeben:

```bash
docker build \
  --build-arg LEITSTAND_COMMIT=$(git rev-parse HEAD) \
  --build-arg LEITSTAND_BRANCH=$(git rev-parse --abbrev-ref HEAD) \
  --build-arg LEITSTAND_COMMITTED=$(git show -s --format=%cI HEAD) \
  --build-arg LEITSTAND_BUILT=$(date -u +%Y-%m-%dT%H:%M:%SZ) \
  -t leitstand .
```

Ohne diese Angaben läuft alles genauso, die Zeile sagt dann nur `◇ Dateistand`.
Ein **nicht ersetzter** Bauparameter wird verworfen statt angezeigt — eine falsche
Fassungsangabe wäre beim Ausrollen schlimmer als gar keine, weil man ihr glaubt.

## Vollständig verwaltbar

Unter **Verwaltung** wird der gesamte Bestand gepflegt — nichts davon braucht
einen Texteditor:

| Reiter | Was dort geht |
|---|---|
| **Systeme** | anlegen, ändern, löschen · Typ, Adresse, Beschreibung · Überwachung abschalten · API-Zugangsdaten hinterlegen · **Verbindung testen** mit Einzelschritten |
| **Standorte** | anlegen, ändern, löschen · **vierstelliges Kürzel** (Land + Stadt, z. B. `DEKO`), Ort, Anschluss, WAN · **Hauptstandort** festlegen (Mitte der Topologie) |
| **Tunnel** | anlegen, ändern, löschen · Strecke, Transfernetz, Gegenstelle im Tunnel · **beide WireGuard-Enden** auswählen, Transfernetz und Gegenstelle aus den Peers übernehmen · das Interface wird vom verknüpften Peer **gelesen** und nur dort gefragt, wo es niemand melden kann — dann als Auswahl über die gemeldeten Namen |
| **Startseite** | Gruppen anlegen, umbenennen, sortieren · Verknüpfungen hinzufügen, mit System verbinden, sortieren, löschen |
| **Schwellwerte** | Intervall, Zeitlimit, Fehlschläge bis Rot, „langsam“, Zertifikatsfristen, eigensignierte Zertifikate bewerten oder übergehen, Verlaufslänge, ICMP |
| **Wartung** | Wartungsfenster, einmalig oder wiederkehrend, für System, Standort oder Typ |
| **Benachrichtigung** | ntfy und Totmannschalter einrichten und **testen** — siehe *Geweckt werden* |
| **Sicherung** | frühere Stände ansehen — Sicherung und Tagesauszüge, je mit Inhalt — und einen davon **zurückholen** |

Alles landet in derselben `inventory.yaml`, die sich auch von Hand bearbeiten
lässt; vor jedem Schreiben wird eine Sicherung als `.bak` daneben abgelegt.
Nach einer Änderung von Hand: *Bestand neu einlesen*.

## Proxmox hinzufügen

In der Oberfläche: **Verwaltung → + System**

1. Kennung (muss dem **Knotennamen im Cluster** entsprechen, z. B. `pve-hq-01`),
   Typ *Proxmox VE*, Standort, IP-Adresse
2. Zugangsdaten: Benutzer `leitstand@pve`, Token-ID `ro`, Geheimnis
3. **Verbindung testen** — zeigt jeden Schritt einzeln: ICMP, Port, TLS und den
   API-Aufruf samt Version. Schlägt etwas fehl, steht dabei, woran es liegt.
4. Speichern — der Bestand wird nach `inventory.yaml` geschrieben (Sicherung als
   `inventory.yaml.bak`), das Geheimnis nach `secrets.json` mit Rechten `0600`.

Das Token vorher in Proxmox anlegen unter
`Datacenter → Permissions → API Tokens`, dazu dem Benutzer die Rolle
`PVEAuditor` auf `/` mit Vererbung geben. **Nur lesend** — der Leitstand
schreibt nichts.

### Backup Server: eigener Port, eigene Rolle

Der Backup Server hört auf **8007** statt 8006 und hat eine eigene
Rechteverwaltung — `PVEAuditor` gibt es dort nicht. Token anlegen unter
`Configuration → Access Control → API Token`, danach unter *Permissions* die
Rolle **`Audit`** auf Pfad `/` mit *Propagate* eintragen, und zwar **auf die
Token-ID** (`leitstand@pbs!ro`), nicht nur auf den Benutzer: PBS schneidet die
Rechte des Tokens mit denen seines Benutzers, ein Token ohne eigenen Eintrag
darf nichts.

`Audit` deshalb, weil der Leitstand zwei Dinge liest: die Datastore-Belegung
(`Datastore.Audit`) und die Aufgabenliste (`Sys.Audit` auf `/system/tasks`).
Mit `DatastoreAudit` allein kommt die Belegung an, die fehlgeschlagenen
Verify- und GC-Aufträge aber nicht — und die Ampel bliebe still grün, weil PBS
die Liste nach Rechten filtert, statt den Aufruf abzulehnen.

## Wenn ein System nichts liefert

Erreichbar, Token hinterlegt, Rechte gesetzt — und trotzdem keine Kennzahlen.
Von außen ist nicht zu erraten, an welcher Stelle es klemmt, deshalb zeigt die
**Diagnose** jeden Aufruf einzeln, den der Sammler macht.

In der Oberfläche: System anklicken → **Diagnose**. Oder im Terminal:

```bash
cd server && npm run probe                 # Übersicht aller Systeme mit Sammler
npm run probe pve-01                       # eines, jeder Aufruf einzeln
docker exec leitstand node src/cli.js pve-01   # im Container
```

```
System   pve-01  (pve)
API      https://10.10.1.11:8006
Zugang   PVEAPIToken=leitstand@pve!ro=••••••••

Netz
  OK  tcp/8006       3 ms  Port 8006 offen

API
  OK  /version              -> Version 8.3.2 (8.3)
  OK  /nodes                -> 1 Knoten: pve-01 — „pve-01" passt zur Kennung
  !!  /cluster/resources    -> Zugriff verweigert (403)

Woran es hängt:
  Angemeldet, aber ohne Leserechte: /cluster/resources. Rolle PVEAuditor auf /
  mit Vererbung setzen — bei „Privilege Separation“ dem Token selbst, nicht
  nur dem Benutzer.
```

Das **Geheimnis verlässt den Dienst nie**, auch nicht in der Diagnose: gezeigt
wird die *Form* der Kopfzeile, damit ein Tippfehler in der Token-ID auffällt,
ohne den Schlüssel preiszugeben. Ein Test wacht darüber. Der Bericht lässt sich
deshalb bedenkenlos in eine Meldung kopieren — in der Oberfläche über *Als Text*.

Die häufigsten Befunde:

| Was dasteht | Was zu tun ist |
|---|---|
| `kein API-Token hinterlegt` | Verwaltung → System bearbeiten → Zugangsdaten |
| `401` / Anmeldung abgelehnt | Token-ID lautet vollständig `Benutzer@Realm!Name`; das Geheimnis gibt es nur beim Anlegen zu sehen |
| `403` auf `/cluster/resources` | Rolle `PVEAuditor` auf `/` mit Vererbung — bei *Privilege Separation* dem **Token**, nicht nur dem Benutzer |
| Liste kommt **leer** zurück | dasselbe: Proxmox filtert diese Liste nach Rechten, statt sie abzulehnen |
| `NUR Knoten-Einträge` | der Token darf die Knoten sehen, aber weder Gäste noch Speicher — die Rolle greift nicht auf `/` |
| `Kennung kommt in der Knotenliste nicht vor` | die Kennung muss dem Knotennamen im Cluster entsprechen |
| `404` | falscher Port: VE 8006, Backup Server 8007, Mail Gateway 8006 |

**Proxmox Mail Gateway kennt keine API-Token.** Das ist der Fallstrick dieser
Anbindung: seine API-Dokumentation weist Token an jedem Endpunkt als erlaubt aus
— die Beschreibung wird aus derselben Vorlage erzeugt wie die von Proxmox VE —,
sein HTTP-Dienst weist sie aber vor jeder Rechteprüfung ab
(`die "API tokens not implemented"`, `src/PMG/HTTPServer.pm`). Wer eine
Token-Kopfzeile schickt, bekommt eine wortlose 401 und sucht danach am falschen
Ende. Angemeldet wird deshalb wie an der Oberfläche: Benutzer und Passwort gegen
`/access/ticket`, danach das Ticket als Cookie `PMGAuthCookie`. Es gilt zwei
Stunden, der Leitstand erneuert es nach 90 Minuten und bei einer 401 sofort —
ein Anmeldevorgang je Durchlauf stünde alle 15 s im Syslog des Gateways.

Der zweite Fallstrick sitzt in derselben Anfrage: ihr Rumpf **muss seine Länge
ansagen**. Ohne `Content-Length` schickt Node ihn stückweise, und
`pve-http-server` lehnt `Transfer-Encoding: chunked` mit einer **501** ab —
noch bevor jemand die Zugangsdaten ansieht. Das sieht aus wie ein Gerätefehler
und ist eine fehlende Kopfzeile.

Anzulegen ist ein Konto unter *Configuration → User Management* im Realm
`pmg`, Rolle **Auditor**. Sie deckt alles ab, was gelesen wird: Statistik,
Warteschlange, Dienste, Quarantänegröße, Signaturstand. Der Benutzername gehört
**mit Realm** in das Formular (`leitstand@pmg`) — ohne ihn hängt PMG
`@quarantine` an und lehnt ab.

**Bei Mailcow ist der Schlüssel nur die halbe Anmeldung.** mailcow prüft
zusätzlich die Quell-IP gegen das Feld *allow from* des Schlüssels und
antwortet sonst mit derselben `401` wie bei einem falschen Schlüssel — nur die
Meldung im Rumpf unterscheidet sie:
`api access denied for ip 10.0.0.7`. Diese Zeile nennt die Adresse, die mailcow
**tatsächlich** gesehen hat; hinter einem Reverse Proxy ist das dessen Adresse
und nicht die des Leitstands. Die Diagnose zeigt sie im Klartext, statt sie
hinter „401" verschwinden zu lassen. Der Schlüssel selbst wird unter
*Configuration → Access → API* erzeugt; **„Read-Only Access" genügt.**

**pfSense** braucht das Paket `pfSense-pkg-API` — und das ist der Haken: es steht
**nicht** im Paketverzeichnis von pfSense, sondern ist ein Fremdprojekt, das von
Hand aus dessen Veröffentlichungen installiert wird, und für neuere
pfSense-Fassungen gibt es nicht immer eine passende. Wer es nicht hat, bekommt
von pfSense weiterhin nur Erreichbarkeit, Antwortzeit und Zertifikat; das ist
keine Fehleinrichtung, sondern der Stand der Dinge. Ist es vorhanden: unter
*System → API* einen Schlüssel erzeugen. Welche Fassung des Pakets läuft, findet
der Leitstand selbst heraus — Fassung 2 meldet mit `X-API-Key` an, Fassung 1 mit
Client-ID und Token.

Für **beide** Bauarten gilt: die Antwortfelder sind nirgends verbindlich
beschrieben. Die Diagnose zeigt deshalb zu jedem geglückten Aufruf die
**tatsächlichen Feldnamen**. Fehlt danach eine Zahl in der Oberfläche, ist das
der Bericht, an dem sich der Sammler nachziehen lässt.

**OPNsense** meldet sich anders an: HTTP Basic mit API-Schlüssel und Secret, beide
aus derselben Datei, die OPNsense unter *System → Access → Users* erzeugt. Die
Diagnose kennt die Pfade in beiden Schreibweisen (`systemInformation` der
älteren Fassungen und `system_information` der neueren) und berichtet, welche
geantwortet hat. Zu jedem erfolgreichen Aufruf zeigt sie die **Feldnamen** der
Antwort — die OPNsense-Dokumentation nennt die Endpunkte, aber keine
Antwortschemata, und daraus wird der Sammler gebaut. Schlüsselmaterial in den
Antworten (private_key, psk …) wird dabei ausdrücklich verborgen.

## Bedienung

| Eingabe | Wirkung |
|---|---|
| `⌘K` / `Strg+K` | Kommandopalette: Sprung zu Host, Standort, Tunnel, Störung, Link |
| `1` – `9` | Ansicht wechseln |
| `Esc` | Inspector, Formular oder Palette schließen |
| Klick auf ein System | eigene Seite: Verlauf über 24 h / 7 / 30 Tage, Stammdaten, Prüfungen, Meldungen |
| Klick auf Standort, Tunnel, Störung | Inspector rechts mit Details und Aktionen |
| Kopfleiste `HQ RZ …` | Standortfilter über alle Ansichten |
| „Nur Probleme" | blendet alles Grüne aus |
| `◐` | Hell/Dunkel |

## Aufbau

```
Dockerfile                Abbild mit Dienst und Oberfläche
docker-compose.yml        Stack für Portainer
.env                      Port, Zeitzone, Ablageort, Abbild-Tag
.github/workflows/        baut das Abbild bei jedem Push auf main

server/
  inventory.yaml          Beispielbestand — Vorlage für den ersten Start
  src/probe.js            ICMP, TCP, TLS-Restlaufzeit, DNS, HTTP
  src/inventory.js        Laden, Prüfen, Zurückschreiben (mit Sicherung)
  src/engine.js           Ampeln, Verlauf, Störungen, Standort-Bündelung
  src/verlauf.js          Zeitreihen auf der Platte: verdichten, schreiben, lesen
  src/collectors/proxmox.js   VE und Backup Server
  src/collectors/pmg.js       Mail Gateway: Ticket statt Token, eigener Takt
  src/collectors/mailcow.js   Container, Warteschlange mit Grund, Postfächer, rspamd
  src/collectors/opnsense.js  Fassung, Speicher, Platte, Durchsatz, WireGuard
  src/collectors/adguard.js   Anfragen, Blockanteil, Bearbeitungszeit, Filterlisten
  src/collectors/portainer.js Umgebungen, Stacks, Container — und wer klemmt
  src/collectors/index.js     alle Sammler an einer Stelle
  src/wartung.js          Wartungsfenster: wann eines läuft und wofür es gilt
  src/alarm.js            Meldung über ntfy, Totmannschalter — ab Werk aus
  src/secrets.js          Zugangsdaten, 0600, nach außen nur maskiert
  src/api.js              Zustand in der Form, die die Oberfläche erwartet
  src/version.js          welche Fassung läuft: Abbild, Arbeitsbaum oder Dateistand
  src/diagnose.js         jeden Aufruf des Sammlers einzeln zeigen
  src/cli.js              dieselbe Diagnose im Terminal (npm run probe)
  src/server.js           HTTP, SSE, Verwaltungs-Schnittstelle
  test/                   Tests, u. a. gegen einen nachgebauten Proxmox

ui/                       Die Oberfläche, vom Dienst ausgeliefert
  assets/live.js          Brücke zum Server: Erstabruf, SSE, Wiederverbinden
  assets/app.js           Zustand, Ansichten, Inspector, Verwaltung
  assets/examples.js      je ein Muster für das, was noch nicht angebunden ist

ARCHITECTURE.md           Zielarchitektur und Ausbaustufen
docs/DATA-SOURCES.md      je System: Zugang, Endpunkte, Kennzahlen, Mail-Alarme
```

## Tests

```bash
cd server && npm test
```

Geprüft wird gegen echte offene und geschlossene Ports sowie gegen
nachgebaute Endpunkte für Proxmox, den Mail Gateway, Mailcow, AdGuard Home,
Portainer und den UniFi Controller (`test/fake-proxmox.js`, `test/fake-pmg.js`,
`test/fake-mailcow.js`, `test/fake-dienste.js`, `test/fake-unifi.js`), die auch
401 und 403 richtig beantworten. Dadurch lässt sich jeder Sammler vollständig
prüfen, ohne ein echtes Gerät anzufassen — samt der Eigenheiten, an denen es im
Betrieb hängt: Portainer filtert Listen nach Rechten statt abzulehnen, AdGuard
führt seine Statistik über ein einstellbares Fenster, der UniFi Controller
antwortet je nach Bauart unter zwei verschiedenen Präfixen und mit zwei
verschiedenen APIs, und der Mail Gateway
**weist eine Token-Kopfzeile ab**, statt sie zu prüfen. Genau deshalb tut der
nachgebaute Gateway das auch: ein Testserver, der Token freundlich annimmt,
hätte die Anbindung grün gemeldet, während gegen das echte Gerät jeder Abruf
mit 401 endet.

`test/ui.test.js` zeichnet die Oberfläche ohne Browser: die Ansichten sind reine
Funktionen von Zustand nach HTML, also lassen sie sich mit einer echten
Serverantwort füttern und einzeln prüfen. Damit fällt auf, was sonst erst im
Betrieb auffiele — ein `NaN` in einer Summe über unbekannte Werte, eine Division
durch null bei leerem Bestand, ein Beispiel in einer Ansicht, die messen kann.

## Gestaltung

Dunkel als Grundzustand, weil das Werkzeug dauerhaft auf einem Zweitbildschirm
läuft. **Die einzige laute Farbe ist ein Problem:** Chrome und Akzent bleiben
zurückhaltend, gesättigtes Rot, Amber und Grün sind ausschließlich für Zustände
reserviert. Kanten sind eckig (2 px) — Rack-Vokabular. Schrift: Archivo für
Überschriften, IBM Plex Sans für Fließtext, IBM Plex Mono für alles, was
ausgerichtet gelesen wird. Ein helles Thema ist vollständig mitgeführt.

## Nächste Schritte

**Beim Einrichten:**

1. Unter *Verwaltung → Standorte* die eigenen Standorte anlegen und den
   Hauptstandort setzen
2. Unter *Verwaltung → Systeme* die Beispiele durch die echten Geräte ersetzen —
   Kennung, Typ, IP genügen, die Prüfungen leiten sich daraus ab
3. Für Proxmox die Token hinterlegen und *Verbindung testen* — danach sind die
   Ansicht *Virtualisierung* (Knoten, Softwarestand, jeder Gast mit Auslastung)
   und die Speicherbelegung echt. Läuft ein Host bekanntermaßen voll, bekommt er
   unter *Verwaltung → System bearbeiten → Schwellwerte* seine eigene Grenze,
   statt jede Nacht rot zu leuchten
4. Für den **Mail Gateway** ein Konto anlegen (Realm `pmg`, Rolle *Auditor*)
   und Benutzer **mit Realm** samt Passwort hinterlegen — kein Token, PMG kennt
   keine. Für **Mailcow** einen API-Schlüssel („Read-Only") erzeugen und die
   Adresse des Leitstands in *allow from* eintragen. Danach ist die Ansicht
   *Mail* echt: Durchsatz und Warteschlange beider Systeme in einer Tabelle,
   Quarantäne, Signaturstand, Container und Postfächer
5. Tunnel eintragen (Gegenstelle im Transfernetz) und die Startseite befüllen
6. Unter *Verwaltung → Benachrichtigung* ntfy und den Totmannschalter einrichten
   und beide testen — vorher weckt der Leitstand niemanden
7. Bei der Firewall den API-Schlüssel hinterlegen, dann am Tunnel den
   **WireGuard-Peer** auswählen — danach steht in der Tunnelzeile der echte
   Handshake statt eines Strichs

**Am Werkzeug:**

8. OPNsense: die HAProxy-Backends — Schnittstellen, Gateways,
   Zustandstabelle und CARP stehen; ein Dienst, der von außen erreichbar
   aussieht, intern aber auf null Servern läuft, fällt sonst erst dem
   Benutzer auf
9. Alarm-Postfach anbinden (IMAP IDLE + Regelwerk)
10. TrueNAS und Home Assistant über ihre API lesen
