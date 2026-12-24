/* Wartungsfenster: angekündigte Unruhe.

   Ein geplanter Neustart darf keine Störung erzeugen. Sonst gewöhnt man
   sich daran, Meldungen wegzuklicken, und genau dann geht die echte unter.

   Im Fenster wird weiter gemessen, und die Ampel zeigt, was gemessen wird —
   es entsteht daraus nur keine *neue* Störung, und niemand wird geweckt. Was
   vorher schon offen war, bleibt offen. Hält etwas nach dem Fenster an, wird
   es mit dem nächsten Durchlauf zur Störung wie jede andere.

   Die Zeiten sind Ortszeit des Dienstes (TZ). Der **Beginn** ist eine
   Uhrzeit: „sonntags 03:00" bleibt 03:00, auch nach der Umstellung. Die
   **Dauer** ist verstrichene Zeit: zwei Stunden sind zwei Stunden, auch in
   der Nacht, in der die Uhr dabei springt. Fällt der Beginn in die Stunde,
   die es im Frühjahr nicht gibt, beginnt das Fenster nach dem Sprung; die
   doppelte Stunde im Herbst zählt beim ersten Mal. */

const TAGE = ["so", "mo", "di", "mi", "do", "fr", "sa"];      /* wie Date#getDay */
const LANG = { mo: "Montag", di: "Dienstag", mi: "Mittwoch", do: "Donnerstag", fr: "Freitag", sa: "Samstag", so: "Sonntag" };
const WOCHE = ["mo", "di", "mi", "do", "fr", "sa", "so"];
const MIN = 60_000;

/* Ein wiederkehrendes Fenster von 24 Stunden, täglich, wäre keine Wartung
   mehr, sondern eine abgestellte Überwachung, die aussieht wie eine
   angestellte. Dafür gibt es den Schalter „Überwachen" am System. */
const HOECHSTENS = 23 * 60, EINMALIG_HOECHSTENS = 30 * 1440;

const liste = v => (v == null || v === "" ? [] : [].concat(v)).map(x => String(x).trim()).filter(Boolean);

/* Rückt nur zurecht und wirft nie: ein krummes Fenster in einer von Hand
   bearbeiteten Datei darf nicht die ganze Überwachung mitnehmen. */
export function normalizeWartung(w, n = 0) {
  const o = w && typeof w === "object" ? w : {};
  const tage = liste(o.tage).map(t => t.toLowerCase().slice(0, 2));
  const datum = String(o.datum ?? "").trim();
  return {
    id: String(o.id ?? `w${n + 1}`), name: String(o.name ?? "").trim() || "Wartung",
    ...(datum ? { datum } : { tage: WOCHE.filter(t => tage.includes(t)).concat(tage.filter(t => !LANG[t])) }),
    zeit: String(o.zeit ?? "").trim(), dauer: Number(o.dauer),
    systeme: liste(o.systeme), standorte: liste(o.standorte), typen: liste(o.typen)
  };
}

function kalendertag(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s || "");
  if (!m) return null;
  const [j, mo, t] = [+m[1], +m[2] - 1, +m[3]], d = new Date(j, mo, t);
  return d.getFullYear() === j && d.getMonth() === mo && d.getDate() === t ? [j, mo, t] : null;
}
function uhrzeit(s) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(s || "");
  return m && +m[1] < 24 && +m[2] < 60 ? [+m[1], +m[2]] : null;
}

/* Gibt den Grund zurück, warum sich daraus kein Zeitraum ergibt — oder null. */
export function pruefeZeit(w) {
  if (!uhrzeit(w.zeit)) return `Beginn „${w.zeit}" ist keine Uhrzeit — erwartet wird HH:MM, z. B. 03:00.`;
  if (w.datum !== undefined && !kalendertag(w.datum)) return `„${w.datum}" ist kein Datum — erwartet wird JJJJ-MM-TT.`;
  const fremd = (w.tage || []).find(t => !LANG[t]);
  if (fremd) return `„${fremd}" ist kein Wochentag — erlaubt sind mo, di, mi, do, fr, sa, so.`;
  if (!Number.isInteger(w.dauer) || w.dauer < 1) return "Die Dauer fehlt — in ganzen Minuten.";
  if (w.datum && w.dauer > EINMALIG_HOECHSTENS) return "Ein einmaliges Fenster dauert höchstens 30 Tage.";
  if (!w.datum && w.dauer > HOECHSTENS)
    return "Ein wiederkehrendes Fenster dauert höchstens 23 Stunden. Soll etwas gar nicht überwacht werden, gibt es dafür den Schalter am System.";
  return null;
}
/* Beim Schreiben auch die Ziele: ein Fenster, das für nichts gilt, sieht aus
   wie eine Vorkehrung und ist keine. */
export function pruefeWartung(w, inv, typen = {}) {
  const grund = pruefeZeit(w);
  if (grund) return grund;
  const fehlt = [
    ...w.systeme.filter(id => ![...inv.hosts, ...inv.tunnels].some(x => String(x.id) === id)).map(id => `System „${id}“`),
    ...w.standorte.filter(id => !inv.sites.some(s => s.id === id)).map(id => `Standort „${id}“`),
    ...w.typen.filter(t => !(t in typen)).map(t => `Typ „${t}“`)
  ];
  if (fehlt.length) return `Nicht angelegt: ${fehlt.join(", ")}.`;
  if (!w.systeme.length && !w.standorte.length && !w.typen.length)
    return "Wofür gilt das Fenster? Mindestens ein System, ein Standort oder ein Typ muss gewählt sein.";
  return null;
}

/* Das laufende Fenster und das nächste — als Millisekunden, oder null.

   Gesucht wird im Kalender, nicht mit 24-Stunden-Schritten: die gingen in
   der Nacht der Umstellung um eine Stunde daneben. Zurückgeschaut wird so
   weit, wie ein Fenster über Mitternacht hinausreichen kann. */
export function zeitraum(w, jetzt = Date.now()) {
  if (pruefeZeit(w)) return { laeuft: null, naechstes: null };
  const [h, m] = uhrzeit(w.zeit);
  const ab = (j, mo, t) => { const von = new Date(j, mo, t, h, m).getTime(); return { von, bis: von + w.dauer * MIN }; };
  const alle = [];
  if (w.datum) alle.push(ab(...kalendertag(w.datum)));
  else {
    const d = new Date(jetzt);
    for (let i = -2; i <= 8; i++) {
      const tag = new Date(d.getFullYear(), d.getMonth(), d.getDate() + i, 12);
      if (w.tage.length && !w.tage.includes(TAGE[tag.getDay()])) continue;
      alle.push(ab(tag.getFullYear(), tag.getMonth(), tag.getDate()));
    }
  }
  return { laeuft: alle.filter(f => f.von <= jetzt && jetzt < f.bis).at(-1) || null, naechstes: alle.find(f => f.von > jetzt) || null };
}

/* Welches Fenster gilt für diesen Gegenstand gerade? Ein Standort nimmt
   seine Systeme mit und jeden Tunnel, der dort endet — steht die Firewall
   einer Seite still, steht die Strecke. */
export function wartungFuer(inv, art, id, jetzt = Date.now()) {
  if (!inv.wartung?.length) return null;
  const x = art === "tunnel" ? inv.tunnels.find(t => t.id === id) : art === "site" ? null : inv.hosts.find(h => h.id === id);
  let gilt = null;
  for (const w of inv.wartung) {
    const trifft = art === "site" ? w.standorte.includes(id)
      : !!x && (w.systeme.includes(id) || (art === "tunnel" ? w.standorte.includes(x.a) || w.standorte.includes(x.b)
        : w.typen.includes(x.type) || w.standorte.includes(x.site)));
    const f = trifft && zeitraum(w, jetzt).laeuft;
    if (f && (!gilt || f.bis > gilt.bis)) gilt = { id: w.id, name: w.name, bis: f.bis };
  }
  return gilt && { ...gilt, bis: new Date(gilt.bis).toISOString() };
}

/* Ein gelöschtes System verschwindet auch aus den Fenstern. Bleibt eines
   dabei ohne Ziel, geht es mit — es gälte für nichts mehr. */
export function ohneZiele(wartung = [], { systeme = [], standorte = [] }) {
  return wartung.map(w => ({ ...w, systeme: w.systeme.filter(x => !systeme.includes(x)), standorte: w.standorte.filter(x => !standorte.includes(x)) }))
    .filter((w, i) => w.systeme.length || w.standorte.length || w.typen.length
      || !(wartung[i].systeme.length || wartung[i].standorte.length));
}

export function wannText(w) {
  if (w.datum) return `einmalig am ${w.datum.split("-").reverse().join(".")} um ${w.zeit}`;
  if (!w.tage.length || w.tage.length === 7) return `täglich um ${w.zeit}`;
  return `${w.tage.length === 1 ? `jeden ${LANG[w.tage[0]] || w.tage[0]}` : w.tage.map(t => LANG[t]?.slice(0, 2) || t).join(", ")} um ${w.zeit}`;
}

/* Für die Oberfläche: das Fenster, wie es eingetragen ist, und was daraus
   gerade folgt. */
export function wartungViews(inv, typen, jetzt = Date.now()) {
  const iso = t => (t == null ? null : new Date(t).toISOString());
  return (inv.wartung || []).map(w => {
    const { laeuft, naechstes } = zeitraum(w, jetzt);
    return { ...w, dauer: Number.isFinite(w.dauer) ? w.dauer : null, wann: wannText(w), fehler: pruefeWartung(w, inv, typen),
      seit: iso(laeuft?.von), bis: iso(laeuft?.bis), naechstes: iso(naechstes?.von) };
  });
}
