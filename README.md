# CAM Do

La to-do list di CAM. Claude scrive il piano, CAM spunta.

- **oggi**: le rimaste in cima, poi la giornata blocco per blocco (ogni blocco di calendario con le sue cose da fare), poi "quando capita" con il campo per aggiungere al volo (`#lavoro`, `#kōki`, `#siti`).
- **settimana**: i 7 giorni da oggi e "prima o poi".
- **calendario**: i blocchi dei 7 giorni, in sola lettura.

Questo repo è pubblico e contiene **solo l'app**. I dati stanno in un repo **privato** a parte (di default `whimsicam/camdo-data`). Senza token l'app mostra dati finti (modalità demo).

## Messa in funzione

1. **Pubblicare l'app**: Settings → Pages → *Deploy from a branch* → `main` / `(root)`. L'indirizzo sarà `https://whimsicam.github.io/camdo/`.
2. **Repo dei dati** `camdo-data` (privato), con dentro:
   ```
   data/tasks.json      {"updated": null, "tasks": []}
   data/calendar.json   {"updated": null, "days": {}}
   ```
3. **Token** (uno per dispositivo): GitHub → Settings → Developer settings → *Fine-grained tokens* → Generate.
   - Repository access: *Only select repositories* → `camdo-data`
   - Permissions → Repository → **Contents: Read and write** (nient'altro)
   - Nell'app: ⚙ → incolla il token → salva.
4. **Installare**:
   - PC (Chrome/Edge): icona "Installa" nella barra dell'indirizzo, poi fissala sulla barra delle applicazioni.
   - iPhone (Safari): Condividi → *Aggiungi alla schermata Home*.

## Siri: "Aggiungi a CAM Do"

Comando rapido che crea un file di testo in `data/inbox/` di `camdo-data`; l'app lo unisce a `tasks.json` all'apertura (va in "quando capita" di oggi, il `#tag` diventa l'etichetta).

1. *Chiedi testo* — "Cosa aggiungo?"
2. *Codifica* (Base64) il testo
3. *Ottieni contenuti di URL*
   - URL: `https://api.github.com/repos/whimsicam/camdo-data/contents/data/inbox/` + *Data attuale* (formato `yyyyMMdd-HHmmss`) + `.txt`
   - Metodo: **PUT**
   - Intestazioni: `Authorization: Bearer <token>`, `Accept: application/vnd.github+json`
   - Corpo JSON: `message` = `siri`, `content` = il testo in Base64

## Dati

`data/tasks.json`
```json
{ "updated": "2026-11-30T17:00:00+01:00",
  "tasks": [ { "id": "t_20261130_01", "title": "…", "tag": "lavoro", "date": "2026-11-30", "block": "15:45",
               "done": false, "doneAt": null, "createdAt": "…", "by": "claude", "note": "" } ] }
```
- `date: null` → "prima o poi". `block` = ora d'inizio del blocco di quel giorno in `calendar.json`; `null` → "quando capita".
- Un blocco finito con cose non fatte: l'app le mostra tra le rimaste ("era alle 15:45"); i giorni passati: "da ieri", "da ven".
- `by`: `claude` | `cam` | `siri`.

`data/calendar.json`
```json
{ "updated": "2026-11-30T17:00:00+01:00",
  "days": { "2026-11-30": [ { "start": "15:45", "end": "18:45", "title": "Report EGM", "cal": "work" } ] } }
```

Ogni spunta o aggiunta è un commit su `data/tasks.json`. Se il file è cambiato nel frattempo, l'app lo rilegge e riapplica la modifica. Offline le modifiche restano in coda e partono quando torna la rete.

## Codice

HTML, CSS e JavaScript senza dipendenze né build: `index.html`, `style.css`, `app.js`, `sw.js` (cache per l'offline), `manifest.webmanifest`, `icons/`.
