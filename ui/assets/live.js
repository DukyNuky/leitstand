/* Brücke zum Server.

   Wird als erstes Skript geladen und holt sofort /api/state. Antwortet
   niemand, bleibt die Oberfläche leer und sagt das — es gibt keinen
   Beispielbestand mehr, auf den sie zurückfallen könnte. Eine Überwachung,
   die im Zweifel etwas anzeigt, ist schlimmer als eine, die schweigt.

   Danach hält eine SSE-Verbindung die Anzeige aktuell; fällt sie aus, wird
   in wachsenden Abständen erneut versucht. */

(() => {
  const L = {
    pending: true,
    live: false,
    lastRun: null,
    interval: null,
    error: null,
    stale: false,
    zustand: null,                    /* der zuletzt empfangene, vollständige Zustand */
    handlers: { state: [], fail: [], stale: [] }
  };
  window.LEITSTAND = L;

  const ruf = (fn, arg) => { try { fn(arg); } catch (e) { console.error(e); } };
  const fire = (kind, arg) => { for (const fn of L.handlers[kind]) ruf(fn, arg); };

  /* Wer sich später anmeldet, bekommt nachgereicht, was er verpasst hat.

     Ohne das gab es ein Rennen, das ausgerechnet auf dem Telefon regelmäßig
     verlorenging: diese Datei wird zuerst geladen und fragt sofort
     `/api/state` ab. `app.js` wird danach geholt — über dieselbe, langsame
     Mobilfunkstrecke. War die Antwort schneller da als das Skript, das sie
     verarbeiten soll, meldete sich `app.js` bei einem Strom an, der längst
     gefeuert hatte. Es sah dann einen Dienst, der angeblich nicht
     antwortete, und blieb dabei — bis jemand von Hand neu lud. Am
     Schreibtisch fiel das nie auf: dort liegt `app.js` im Zwischenspeicher
     und ist vor der Antwort da. */
  L.onState = fn => { L.handlers.state.push(fn); if (L.zustand) ruf(fn, L.zustand); };
  L.onFail = fn => { L.handlers.fail.push(fn); if (!L.pending && !L.live && L.error) ruf(fn, L.error); };
  L.onStale = fn => { L.handlers.stale.push(fn); if (L.stale) ruf(fn, true); };

  /* Erstabruf.

     Zwei Dinge waren hier falsch und haben zusammen dafür gesorgt, dass die
     Seite gelegentlich leer blieb, bis man sie mehrfach neu lud:

     Erstens brach der Abruf schon nach 2,5 s ab. Das ist keine Zeitspanne
     für einen Seitenaufbau — ein Browser hält je Gegenstelle nur sechs
     Verbindungen offen, und jeder offene Reiter belegt eine davon dauerhaft
     mit dem Ereignisstrom. Sind sie belegt, wartet der Abruf in der
     Schlange, statt langsam zu sein. Genau deshalb half ein privates
     Fenster: das hat einen eigenen Vorrat an Verbindungen.

     Zweitens war ein Fehlschlag endgültig. Es gab keinen weiteren Versuch,
     und der Ereignisstrom wurde gar nicht erst geöffnet — die Seite blieb
     leer, bis jemand von Hand neu lud.

     Jetzt: großzügiges Zeitlimit, Wiederholung in wachsenden Abständen, und
     der Strom wird auch nach einem Fehlschlag geöffnet. Dessen erste
     Nachricht ist der vollständige Zustand; er kann die Seite also allein
     wieder füllen. */
  const ERSTABRUF_MS = 10000;
  let anlauf = 0, geplant = null, wache = null;

  function connect() {
    clearTimeout(geplant); geplant = null;

    const ctrl = new AbortController();
    const bail = setTimeout(() => ctrl.abort(), ERSTABRUF_MS);

    return fetch("api/state", { signal: ctrl.signal, cache: "no-store" })
      .then(r => (r.ok ? r.json() : Promise.reject(new Error("HTTP " + r.status))))
      .then(st => {
        clearTimeout(bail);
        anlauf = 0;
        L.pending = false; L.live = true; L.error = null; L.stale = false;
        accept(st);
        subscribe();
      })
      .catch(err => {
        clearTimeout(bail);
        L.pending = false; L.live = false;
        L.error = err.name === "AbortError" ? "Zeitüberschreitung — keine Antwort auf /api/state" : err.message;
        fire("fail", L.error);

        anlauf = Math.min(anlauf + 1, 5);
        geplant = setTimeout(connect, 1000 * 2 ** anlauf);   /* 2 s, 4 s, … höchstens 32 s */
        subscribe();
      });
  }
  connect();

  /* Wer zurück auf den Reiter wechselt, will nicht auf den nächsten
     Versuch warten — und ein Telefon, das aus dem Schlaf kommt, hat
     ohnehin gerade alle Verbindungen verloren.

     Geprüft wird auch der veraltete Fall: der Strom gilt noch als lebendig,
     hat aber seit einer Weile nichts mehr geschickt. Genau so sieht ein
     Telefon aus, das zehn Minuten in der Tasche lag. */
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden && (!L.live || L.stale)) L.retry();
  });
  window.addEventListener("online", () => { if (!L.live || L.stale) L.retry(); });
  /* Aus dem Seitenspeicher zurück (Zurück-Taste auf iOS) laufen die Skripte
     nicht erneut — die Verbindung von vorhin ist aber weg. */
  window.addEventListener("pageshow", ev => { if (ev.persisted) L.retry(); });

  /* Von Hand ausgelöster neuer Versuch (Schaltfläche „Erneut verbinden"). */
  L.retry = () => { clearTimeout(wache); if (es) { es.close(); es = null; } retry = 0; anlauf = 0; return connect(); };

  function accept(st) {
    L.lastRun = st.meta?.lastRun || null;
    L.interval = st.meta?.interval || null;
    L.counts = st.meta?.counts || null;
    L.zustand = st;
    stelleWache();
    fire("state", st);
  }

  /* Totmannschalter für den Ereignisstrom.

     Ein abgerissener Strom meldet sich nicht immer. Wechselt das Telefon von
     WLAN auf Mobilfunk oder kommt es aus dem Schlaf, bleibt die Verbindung
     gelegentlich offen und stumm — `onerror` kommt nie. Die Seite zeigte
     dann die Werte von vorhin, ohne Hinweis, dass sie stehengeblieben sind.
     Das ist der gefährlichste Zustand einer Überwachung.

     Der Dienst schickt bei jedem Durchlauf einen vollständigen Zustand.
     Bleibt der über drei Durchläufe aus, gilt der Strom als tot und wird
     neu aufgebaut. */
  function stelleWache() {
    clearTimeout(wache);
    const frist = Math.max(90000, (L.interval || 15) * 3000);
    wache = setTimeout(() => {
      L.stale = true;
      L.error = "Keine Nachricht mehr vom Ereignisstrom";
      fire("stale", true);
      if (es) { es.close(); es = null; }
      subscribe();
    }, frist);
  }

  /* Laufende Aktualisierung */
  let es = null, retry = 0;
  function subscribe() {
    if (!("EventSource" in window)) return poll();
    if (es) return;                       /* nie zwei Ströme nebeneinander */
    es = new EventSource("api/stream");
    es.onmessage = ev => {
      retry = 0;
      anlauf = 0;
      /* Der Strom trägt den vollständigen Zustand. Kam er an, ist der
         Erstabruf gegenstandslos — die geplante Wiederholung entfällt. */
      clearTimeout(geplant); geplant = null;
      L.pending = false; L.live = true; L.stale = false; L.error = null;
      try { accept(JSON.parse(ev.data)); } catch {}
      fire("stale", false);
    };
    es.onerror = () => {
      es.close();
      es = null;
      retry = Math.min(retry + 1, 6);
      /* Ein abgerissener Strom ist erst einmal nur veraltet — die Werte von
         vorhin bleiben stehen, aber sichtbar gekennzeichnet. Erst wenn
         mehrere Versuche scheitern, gilt der Dienst als weg und die
         Oberfläche zeigt gar nichts mehr: alte Werte, die wie aktuelle
         aussehen, sind in einer Überwachung das eigentliche Risiko. */
      L.stale = true;
      L.error = "Verbindung zum Dienst abgerissen";
      if (retry >= 3) { L.live = false; fire("fail", L.error); }
      else fire("stale", true);
      setTimeout(subscribe, 1000 * 2 ** retry);      /* 2 s, 4 s, … höchstens gut eine Minute */
    };
  }
  function poll() {
    setInterval(() => fetch("api/state")
      .then(r => (r.ok ? r.json() : Promise.reject(new Error("HTTP " + r.status))))
      .then(st => { L.live = true; accept(st); })
      .catch(e => { L.live = false; L.error = e.message; fire("fail", L.error); }), 15000);
  }

  /* Schreibende Aufrufe für Oberfläche und Verwaltung.

     Fehlt die Anmeldung, wird danach gefragt und der Aufruf wiederholt —
     wer etwas quittieren will, soll nicht erst eine Seite suchen müssen.
     `still` ist für Aufrufe, die niemand ausgelöst hat: beim Laden der
     Seite soll kein Fenster aufspringen. */
  L.call = async (method, path, body, { still = false } = {}) => {
    const ab = () => fetch(path.replace(/^\//, ""), {
      method,
      headers: body ? { "content-type": "application/json" } : undefined,
      body: body ? JSON.stringify(body) : undefined
    });
    let res = await ab();
    if (res.status === 401 && !still && await L.anmelden()) res = await ab();
    let data = null;
    try { data = await res.json(); } catch {}
    if (!res.ok) throw Object.assign(new Error(data?.error || `HTTP ${res.status}`), { status: res.status });
    return data;
  };

  /* ---------- Anmeldung ----------
     Ein eigenes <dialog> neben der gezeichneten Seite: die wird bei jedem
     Durchlauf neu aufgebaut und risse einem sonst das halb getippte
     Passwort weg. */
  let offen = null;
  L.onAnmeldung = () => {};
  L.anmelden = () => offen || (offen = frage({
    titel: "Anmelden", knopf: "Anmelden",
    text: "Ansehen geht ohne. Zum Ändern braucht es das Passwort der Verwaltung. "
      + "Beim ersten Start steht es im Protokoll des Dienstes (docker logs leitstand).",
    felder: [["passwort", "Passwort", "current-password"]],
    senden: w => ["POST", w]
  }).finally(() => { offen = null; }));
  L.passwortAendern = () => frage({
    titel: "Passwort ändern", knopf: "Ändern",
    text: "Mindestens 10 Zeichen. Alle anderen Geräte werden dabei abgemeldet.",
    felder: [["alt", "Bisheriges Passwort", "current-password"], ["neu", "Neues Passwort", "new-password"],
      ["noch", "Neues Passwort wiederholen", "new-password"]],
    senden: w => {
      if (w.neu !== w.noch) throw new Error("Die beiden neuen Passwörter sind verschieden.");
      return ["PUT", { alt: w.alt, neu: w.neu }];
    }
  });
  L.abmelden = async () => {
    await fetch("api/anmeldung", { method: "DELETE" });
    L.onAnmeldung(false);
  };

  function frage({ titel, text, felder, knopf, senden }) {
    return new Promise(fertig => {
      const d = document.createElement("dialog");
      d.className = "anmeldung";
      d.innerHTML = `<form><h3>${titel}</h3><p>${text}</p>
        ${felder.map(([n, l, ac], i) => `<label class="admin-field"><span class="admin-label">${l}</span>
          <input class="admin-input" type="password" name="${n}" autocomplete="${ac}" required${i ? "" : " autofocus"}></label>`).join("")}
        <p class="anmeldung-fehler" role="alert"></p>
        <div class="row" style="justify-content:flex-end;gap:8px">
          <button class="btn" type="button">Abbrechen</button><button class="btn btn--primary">${knopf}</button></div></form>`;
      const form = d.querySelector("form"), fehler = d.querySelector(".anmeldung-fehler");
      let ok = false;
      d.addEventListener("close", () => { d.remove(); fertig(ok); });
      d.querySelector("button[type=button]").addEventListener("click", () => d.close());
      form.addEventListener("submit", async ev => {
        ev.preventDefault();
        fehler.textContent = "";
        try {
          const [method, rumpf] = senden(Object.fromEntries(new FormData(form)));
          const res = await fetch("api/anmeldung", { method, headers: { "content-type": "application/json" }, body: JSON.stringify(rumpf) });
          if (!res.ok) throw new Error((await res.json().catch(() => null))?.error || `HTTP ${res.status}`);
          ok = true;
          d.close();
          L.onAnmeldung(true);
        } catch (e) { fehler.textContent = e.message; }
      });
      document.body.appendChild(d);
      d.showModal();
    });
  }
})();
