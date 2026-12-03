# CAM Do

La to-do list di CAM. Claude scrive il piano, CAM spunta.

- **oggi**: le rimaste in cima, poi la giornata blocco per blocco (ogni blocco di calendario con le sue cose da fare), poi "quando capita" con il campo per aggiungere al volo (`#lavoro`, `#projects`, `#personale`).
- **settimana**: i 7 giorni da oggi e "prima o poi".
- **calendario**: i blocchi dei 7 giorni, in sola lettura.

I dati stanno in `data/` di questo stesso repo. Le cose da fare le scrive Claude (anche quelle che CAM gli chiede di aggiungere); CAM spunta dall'app.

## Messa in funzione

1. **Pubblicare l'app**: Settings → Pages → *Deploy from a branch* → `main` / `(root)`. L'indirizzo sarà `https://whimsicam.github.io/camdo/`.
2. **Token** (uno per dispositivo), serve per spuntare: GitHub → Settings → Developer settings → *Fine-grained tokens* → Generate.
   - Repository access: *Only select repositories* → `camdo`
   - Permissions → Repository → **Contents: Read and write** (nient'altro)
   - Nell'app: ⚙ → incolla il token → salva. Senza token l'app si apre in sola lettura.
3. **Installare**:
   - PC (Chrome/Edge): icona "Installa" nella barra dell'indirizzo, poi fissala sulla barra delle applicazioni.
   - iPhone (Safari): Condividi → *Aggiungi alla schermata Home*.

Nota: il repo è pubblico, quindi anche `data/` lo è.

## Dati

`data/tasks.json`
```json
{ "updated": "2026-11-30T17:00:00+01:00",
  "tasks": [ { "id": "t_20261130_01", "title": "…", "tag": "lavoro", "date": "2026-11-30", "block": "15:45",
               "done": false, "doneAt": null, "createdAt": "…", "by": "claude", "note": "" } ] }
```
- `date: null` → "prima o poi". `block` = ora d'inizio del blocco di quel giorno in `calendar.json`; `null` → "quando capita".
- Un blocco finito con cose non fatte: l'app le mostra tra le rimaste ("era alle 15:45"); i giorni passati: "da ieri", "da ven".
- `by`: `claude` | `cam`.

`data/calendar.json`
```json
{ "updated": "2026-11-30T17:00:00+01:00",
  "days": { "2026-11-30": [ { "start": "15:45", "end": "18:45", "title": "Report EGM", "cal": "work" } ] } }
```

Ogni spunta o aggiunta è un commit su `data/tasks.json`. Se il file è cambiato nel frattempo, l'app lo rilegge e riapplica la modifica. Offline le modifiche restano in coda e partono quando torna la rete.

## Codice

HTML, CSS e JavaScript senza dipendenze né build: `index.html`, `style.css`, `app.js`, `sw.js` (cache per l'offline), `manifest.webmanifest`, `icons/`.
