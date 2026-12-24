"""Background ingest inside the API process (modular monolith; can become a worker later)."""

from __future__ import annotations

import logging
from datetime import UTC, datetime, timedelta

from apscheduler.schedulers.background import BackgroundScheduler
from apscheduler.triggers.cron import CronTrigger
from apscheduler.triggers.interval import IntervalTrigger

from market_terminal.ingest.news import NewsIngest
from market_terminal.ingest.service import IngestService
from market_terminal.store.backup import DailyBackup

log = logging.getLogger(__name__)

# The Bank of Canada publishes daily FX rates around 16:30 Eastern.
DAILY_TRIGGER = CronTrigger(day_of_week="mon-fri", hour=17, minute=15, timezone="America/Toronto")


def start_scheduler(
    service: IngestService, stale_after: timedelta, quote_refresh: timedelta
) -> BackgroundScheduler:
    scheduler = BackgroundScheduler(daemon=True)
    scheduler.add_job(service.ingest_all, DAILY_TRIGGER, id="daily", coalesce=True)
    # Keep what MON is showing fresh during the day (delayed bars from the provider).
    scheduler.add_job(
        service.refresh_watched,
        IntervalTrigger(seconds=max(1, round(quote_refresh.total_seconds()))),
        args=[quote_refresh, 2 * quote_refresh],
        id="quotes",
        coalesce=True,
        max_instances=1,
    )
    # Catch up once at startup, in the background so the window opens immediately.
    scheduler.add_job(service.ingest_stale, args=[stale_after], id="startup")
    scheduler.start()
    log.info("ingest scheduler started")
    return scheduler


def schedule_news(scheduler: BackgroundScheduler, news: NewsIngest, every: timedelta) -> None:
    """Fetch the news feeds now and then every `every`."""
    scheduler.add_job(
        news.refresh,
        IntervalTrigger(seconds=max(60, round(every.total_seconds()))),
        id="news",
        next_run_time=datetime.now(UTC),
        coalesce=True,
        max_instances=1,
    )


def schedule_backup(scheduler: BackgroundScheduler, backup: DailyBackup) -> None:
    """Check hourly, starting now, whether today's backup still has to be made."""
    scheduler.add_job(
        backup.run_if_due,
        IntervalTrigger(hours=1),
        id="backup",
        next_run_time=datetime.now(UTC),
        coalesce=True,
        max_instances=1,
    )
