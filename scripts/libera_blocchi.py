"""Libera nel calendario i blocchi delle cose spuntate su CAM Do.

Gira su GitHub Actions a ogni modifica di data/tasks.json.
Per ogni blocco (task con `eventId`) le cui cose sono tutte fatte:
- blocco non ancora iniziato  -> l'evento viene cancellato;
- blocco in corso             -> l'evento finisce adesso (resta il tempo usato);
- blocco già finito           -> non si tocca (resta come storico).
Aggiorna di conseguenza data/calendar.json.

Variabili d'ambiente: GOOGLE_SA_KEY (JSON della chiave del service account),
CAL_WORK e CAL_CAMLENDAR (ID dei calendari).
"""
import json
import os
from datetime import datetime, timedelta
from urllib.parse import quote
from zoneinfo import ZoneInfo

from google.auth.transport.requests import AuthorizedSession
from google.oauth2 import service_account

TZ = ZoneInfo("Europe/Rome")
API = "https://www.googleapis.com/calendar/v3/calendars/{cal}/events/{ev}"
TASKS = "data/tasks.json"
CALENDAR = "data/calendar.json"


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

    now = datetime.now(TZ)
    changes = {}  # (date, start, cal) -> nuova fine "HH:MM" oppure None (rimosso)
    for (cal, ev), group in groups.items():
        if not all(t["done"] for t in group) or cal not in cal_ids:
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
