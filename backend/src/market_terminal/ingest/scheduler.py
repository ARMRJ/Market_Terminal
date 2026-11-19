"""Background ingest inside the API process (modular monolith; can become a worker later)."""

from __future__ import annotations

import logging
from datetime import timedelta

from apscheduler.schedulers.background import BackgroundScheduler
from apscheduler.triggers.cron import CronTrigger

from market_terminal.ingest.service import IngestService

log = logging.getLogger(__name__)

# The Bank of Canada publishes daily FX rates around 16:30 Eastern.
DAILY_TRIGGER = CronTrigger(day_of_week="mon-fri", hour=17, minute=15, timezone="America/Toronto")


def start_scheduler(service: IngestService, stale_after: timedelta) -> BackgroundScheduler:
    scheduler = BackgroundScheduler(daemon=True)
    scheduler.add_job(service.ingest_all, DAILY_TRIGGER, id="daily", coalesce=True)
    # Catch up once at startup, in the background so the window opens immediately.
    scheduler.add_job(service.ingest_stale, args=[stale_after], id="startup")
    scheduler.start()
    log.info("ingest scheduler started")
    return scheduler
