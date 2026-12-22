"""Allinea CAM Do al calendario Google (calendario -> CAM Do).

Gira su GitHub Actions ogni ora. Così, se CAM sposta o cancella un evento
dal telefono, CAM Do lo segue da solo.

1. Per ogni cosa non fatta collegata a un blocco (`eventId`):
   - evento spostato   -> aggiorna `date` e `block` con il nuovo giorno/ora;
   - evento cancellato -> la cosa resta da fare ma senza blocco
     (`block: null`, niente `eventId`): Claude la rimette in un blocco al giro dopo.
2. Riscrive data/calendar.json con gli eventi dei prossimi 7 giorni
   (Work + CAMlendar, titoli senza emoji), così anche la vista calendario combacia.

Variabili d'ambiente: GOOGLE_SA_KEY, CAL_WORK, CAL_CAMLENDAR (come libera_blocchi.py).
"""
import json
import os
import re
from datetime import datetime, timedelta
from urllib.parse import quote
from zoneinfo import ZoneInfo

from google.auth.transport.requests import AuthorizedSession
from google.oauth2 import service_account

TZ = ZoneInfo("Europe/Rome")
BASE = "https://www.googleapis.com/calendar/v3/calendars/{cal}/events"
TASKS = "data/tasks.json"
CALENDAR = "data/calendar.json"
DAYS_AHEAD = 7


def clean_title(title):
    """Toglie emoji e simboli iniziali: "🛍️ Guanti" -> "Guanti"."""
    return re.sub(r"^[^\w(\"'«]+", "", title or "").strip() or (title or "").strip()


def local(dt_str):
    return datetime.fromisoformat(dt_str.replace("Z", "+00:00")).astimezone(TZ)


def sync_tasks(tasks, get_event):
    """Aggiorna le task non fatte in base agli eventi. Ritorna l'elenco delle modifiche."""
    log = []
    for t in tasks:
        if t.get("done") or not t.get("eventId"):
            continue
        e = get_event(t.get("cal", "work"), t["eventId"])
        if e is False:  # calendario sconosciuto o errore: non tocco niente
            continue
        if e is None or e.get("status") == "cancelled":
            t["block"] = None
            t.pop("eventId", None)
            t.pop("cal", None)
            log.append(f"blocco cancellato, resta da fare senza orario: {t['title']}")
            continue
        if "dateTime" not in e.get("start", {}):
            new_date, new_block = e["start"]["date"], None
        else:
            start = local(e["start"]["dateTime"])
            new_date, new_block = start.date().isoformat(), start.strftime("%H:%M")
        if (t.get("date"), t.get("block")) != (new_date, new_block):
            log.append(f"spostata: {t['title']} {t.get('date')} {t.get('block')} -> {new_date} {new_block}")
            t["date"], t["block"] = new_date, new_block
    return log


def build_days(events_by_cal, today):
    days = {(today + timedelta(days=i)).isoformat(): [] for i in range(DAYS_AHEAD)}
    for cal, events in events_by_cal.items():
        for e in events:
            if e.get("status") == "cancelled" or "dateTime" not in e.get("start", {}):
                continue
            start, end = local(e["start"]["dateTime"]), local(e["end"]["dateTime"])
            # un evento su più giorni (es. Capodanno) compare in ognuno
            for day in days:
                d0 = datetime.combine(datetime.fromisoformat(day).date(), datetime.min.time(), TZ)
                d1 = d0 + timedelta(days=1)
                if start >= d1 or end <= d0:
                    continue
                days[day].append({
                    "start": start.strftime("%H:%M") if start >= d0 else "00:00",
                    "end": end.strftime("%H:%M") if end < d1 else "24:00",
                    "title": clean_title(e.get("summary")),
                    "cal": cal,
                })
    for blocks in days.values():
        blocks.sort(key=lambda b: (b["start"], b["end"]))
    return days


def save(path, data):
    with open(path, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, indent=2)
        f.write("\n")


def main():
    cal_ids = {"work": os.environ["CAL_WORK"], "camlendar": os.environ["CAL_CAMLENDAR"]}
    creds = service_account.Credentials.from_service_account_info(
        json.loads(os.environ["GOOGLE_SA_KEY"]),
        scopes=["https://www.googleapis.com/auth/calendar.events"],
    )
    s = AuthorizedSession(creds)
    now = datetime.now(TZ)

    def get_event(cal, ev):
        if cal not in cal_ids:
            return False
        r = s.get(BASE.format(cal=quote(cal_ids[cal], safe="")) + "/" + quote(ev, safe=""))
        if r.status_code in (404, 410):
            return None
        if not r.ok:
            print(f"errore {r.status_code} su {ev}: lo salto")
            return False
        return r.json()

    # 1. task
    tasks_data = json.load(open(TASKS, encoding="utf-8"))
    log = sync_tasks(tasks_data["tasks"], get_event)
    if log:
        tasks_data["updated"] = now.isoformat(timespec="seconds")
        save(TASKS, tasks_data)
    for line in log:
        print(line)

    # 2. calendar.json
    today = now.date()
    t_min = datetime.combine(today, datetime.min.time(), TZ)
    t_max = t_min + timedelta(days=DAYS_AHEAD)
    events_by_cal = {}
    for cal, cid in cal_ids.items():
        items, token = [], None
        while True:
            params = {
                "timeMin": t_min.isoformat(), "timeMax": t_max.isoformat(),
                "singleEvents": "true", "orderBy": "startTime", "maxResults": 250,
                "timeZone": "Europe/Rome",
            }
            if token:
                params["pageToken"] = token
            r = s.get(BASE.format(cal=quote(cid, safe="")), params=params)
            r.raise_for_status()
            body = r.json()
            items += body.get("items", [])
            token = body.get("nextPageToken")
            if not token:
                break
        events_by_cal[cal] = items
    days = build_days(events_by_cal, today)

    old = json.load(open(CALENDAR, encoding="utf-8")) if os.path.exists(CALENDAR) else {}
    if old.get("days") != days:
        save(CALENDAR, {"updated": now.isoformat(timespec="seconds"), "days": days})
        print("calendar.json aggiornato")


if __name__ == "__main__":
    main()
