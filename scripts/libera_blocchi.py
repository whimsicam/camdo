"""Libera nel calendario i blocchi delle cose spuntate su CAM Do.

Gira su GitHub Actions a ogni modifica di data/tasks.json.
Per ogni blocco (task con `eventId`) le cui cose sono tutte fatte:
- blocco non ancora iniziato  -> l'evento viene cancellato;
- blocco in corso             -> l'evento finisce adesso (resta il tempo usato);
- blocco già finito           -> non si tocca (resta come storico).
Stessa cosa per i blocchi delle cose eliminate dall'app senza averle fatte
(le trova confrontando data/tasks.json con le sue versioni degli ultimi giorni).
Aggiorna di conseguenza data/calendar.json.

Variabili d'ambiente: GOOGLE_SA_KEY (JSON della chiave del service account),
CAL_WORK e CAL_CAMLENDAR (ID dei calendari).
"""
import json
import os
import subprocess
from datetime import datetime, timedelta
from urllib.parse import quote
from zoneinfo import ZoneInfo

from google.auth.transport.requests import AuthorizedSession
from google.oauth2 import service_account

TZ = ZoneInfo("Europe/Rome")
API = "https://www.googleapis.com/calendar/v3/calendars/{cal}/events/{ev}"
TASKS = "data/tasks.json"
CALENDAR = "data/calendar.json"
HISTORY = "3.days"


def past_versions():
    """Le versioni di tasks.json degli ultimi giorni, dalla più recente."""
    out = subprocess.run(["git", "log", f"--since={HISTORY}", "--format=%H", "--", TASKS],
                         capture_output=True, text=True, check=True).stdout.split()
    for c in out:
        r = subprocess.run(["git", "show", f"{c}:{TASKS}"], capture_output=True, text=True)
        try:
            yield json.loads(r.stdout)["tasks"]
        except (ValueError, KeyError):
            continue


def deleted_blocks(tasks, versions):
    """Blocchi (cal, eventId) di cose eliminate mentre erano ancora da fare,
    che nessuna cosa rimasta usa più. Conta solo l'ultima versione di ogni cosa."""
    ids = {t["id"] for t in tasks}
    used = {t["eventId"] for t in tasks if t.get("eventId")}
    seen, blocks = set(), []
    for version in versions:
        for t in version:
            if t["id"] in ids or t["id"] in seen:
                continue
            seen.add(t["id"])
            key = (t.get("cal", "work"), t.get("eventId"))
            if key[1] and not t.get("done") and key[1] not in used and key not in blocks:
                blocks.append(key)
    return blocks


def main():
    cal_ids = {"work": os.environ["CAL_WORK"], "camlendar": os.environ["CAL_CAMLENDAR"]}
    creds = service_account.Credentials.from_service_account_info(
        json.loads(os.environ["GOOGLE_SA_KEY"]),
        scopes=["https://www.googleapis.com/auth/calendar.events"],
    )
    s = AuthorizedSession(creds)

    tasks = json.load(open(TASKS, encoding="utf-8"))["tasks"]
    groups = {}
    for t in tasks:
        if t.get("eventId"):
            groups.setdefault((t.get("cal", "work"), t["eventId"]), []).append(t)

    to_free = [key for key, group in groups.items() if all(t["done"] for t in group)]
    to_free += deleted_blocks(tasks, past_versions())

    now = datetime.now(TZ)
    changes = {}  # (date, start, cal) -> nuova fine "HH:MM" oppure None (rimosso)
    for cal, ev in to_free:
        if cal not in cal_ids:
            continue
        url = API.format(cal=quote(cal_ids[cal], safe=""), ev=quote(ev, safe=""))
        r = s.get(url)
        if r.status_code in (404, 410) or r.json().get("status") == "cancelled":
            continue
        r.raise_for_status()
        e = r.json()
        if "dateTime" not in e["start"]:
            continue  # eventi di un giorno intero: non li tocco
        start = datetime.fromisoformat(e["start"]["dateTime"]).astimezone(TZ)
        end = datetime.fromisoformat(e["end"]["dateTime"]).astimezone(TZ)
        key = (start.date().isoformat(), start.strftime("%H:%M"), cal)
        if end <= now:
            continue
        if start >= now:
            s.delete(url + "?sendUpdates=none").raise_for_status()
            changes[key] = None
            print(f"cancellato: {e.get('summary')} ({key[0]} {key[1]})")
        else:
            new_end = now.replace(second=0, microsecond=0)
            new_end -= timedelta(minutes=new_end.minute % 5)
            new_end = max(new_end, start + timedelta(minutes=5))
            body = {"end": {"dateTime": new_end.isoformat(), "timeZone": "Europe/Rome"}}
            s.patch(url + "?sendUpdates=none", json=body).raise_for_status()
            changes[key] = new_end.strftime("%H:%M")
            print(f"accorciato: {e.get('summary')} fino alle {changes[key]}")

    if not changes or not os.path.exists(CALENDAR):
        return
    data = json.load(open(CALENDAR, encoding="utf-8"))
    for (day, start, cal), new_end in changes.items():
        blocks = data.get("days", {}).get(day, [])
        for b in list(blocks):
            if b["start"] == start and b.get("cal") == cal:
                if new_end is None:
                    blocks.remove(b)
                else:
                    b["end"] = new_end
    data["updated"] = now.isoformat(timespec="seconds")
    with open(CALENDAR, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, indent=2)
        f.write("\n")


if __name__ == "__main__":
    main()
