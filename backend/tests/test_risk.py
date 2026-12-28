"""Risk: hand-worked cases and a check against numpy, with made-up data."""

import random
from collections.abc import Iterator, Sequence
from datetime import UTC, date, datetime, timedelta
from math import sqrt
from pathlib import Path
from typing import Any

import numpy as np
import pytest
from fastapi.testclient import TestClient

from market_terminal.app import create_app
from market_terminal.config import Settings
from market_terminal.domain.models import Bar, FetchedSeries, Observation, SeriesDef
from market_terminal.portfolio import risk
from market_terminal.store import SeriesStore
from tests.conftest import FakeProvider

END = date(2026, 6, 5)  # a Friday


def weekdays(n: int, end: date = END) -> list[date]:
    out: list[date] = []
    while len(out) < n:
        if end.weekday() < 5:
            out.append(end)
        end -= timedelta(days=1)
    return out[::-1]


def series(*values: float) -> risk.Series:
    return risk.series_of(weekdays(len(values)), values)


def walk(seed: int, n: int, drift: float = 0.0004, size: float = 0.01) -> list[float]:
    """Made-up prices."""
    rng, out = random.Random(seed), [100.0]
    while len(out) < n:
        out.append(out[-1] * (1 + rng.gauss(drift, size)))
    return out


# -- calculations ----------------------------------------------------------------------


def test_drawdown_of_two_falls() -> None:
    s = series(100, 110, 99, 105, 110, 120, 90, 100)
    d = risk.drawdown(s)
    assert d.worst == pytest.approx(-0.25)
    assert (d.peak, d.trough, d.recovered) == (s.dates[5], s.dates[6], None)
    assert d.now == pytest.approx(100 / 120 - 1)
    assert d.longest == (s.dates[4] - s.dates[1]).days
    falls = [0, 0, -0.1, 105 / 110 - 1, 0, 0, -0.25, 100 / 120 - 1]
    assert d.ulcer == pytest.approx(sqrt(sum(f * f for f in falls) / 8))


def test_drawdown_knows_when_it_recovered() -> None:
    s = series(100, 80, 90, 100, 95)
    d = risk.drawdown(s)
    assert (d.peak, d.trough, d.recovered) == (s.dates[0], s.dates[1], s.dates[3])
    rising = risk.drawdown(series(1, 2, 3))
    assert (rising.worst, rising.peak, rising.longest, rising.ulcer) == (0, None, 0, 0)


def test_a_return_to_the_same_price_is_a_recovery_after_compounding() -> None:
    values = [15.124, 15.92, 14.32, 15.92, *[15.44] * 30, 16.5]
    s = series(*values)
    own, whole = risk.drawdown(s), risk.drawdown(risk.combine([(1.0, s)]))
    assert whole.recovered == own.recovered == s.dates[3]
    assert whole.longest == own.longest


def test_the_tail_is_an_average_of_real_days() -> None:
    returns = [n / 1000 for n in range(-20, 80)]  # 100 days; the worst are -2.0%, -1.9%...
    t = risk.tail(returns, 0.05)
    assert (t.days, t.limit) == (5, pytest.approx(-0.016))
    assert t.average == pytest.approx(-0.018)
    assert risk.tail(returns, 0.01) == risk.Tail(1, -0.02, -0.02)
    assert risk.tail(returns[:7], 0.01).days == 1  # never none


def test_worst_month_is_21_trading_days() -> None:
    values = [100.0] * 30 + [100 - n for n in range(1, 22)] + [79.0] * 30
    a = risk.alone(series(*values), 0)
    assert a.worst_month == pytest.approx(-0.21)
    days = weekdays(len(values))
    assert (a.worst_month_start, a.worst_month_end) == (days[29], days[50])


def test_measures_match_numpy() -> None:
    cash = 0.03
    n = 600
    own, market = series(*walk(1, n)), series(*walk(2, n))
    # Half of the market's move, plus its own.
    own = risk.series_of(
        own.dates, [a * b**0.5 for a, b in zip(own.levels, market.levels, strict=True)]
    )
    r, b = np.array(own.returns), np.array(market.returns)
    a = risk.alone(own, cash)
    theirs = risk.alone(market, cash)
    assert a.annual_return is not None and theirs.annual_return is not None
    assert a.annual_return == pytest.approx(own.levels[-1] ** (1 / own.years) - 1)
    assert a.volatility == pytest.approx(r.std(ddof=1) * sqrt(252))
    assert a.downside == pytest.approx(sqrt((np.minimum(r - cash / 252, 0) ** 2).mean() * 252))
    assert a.tail95.average == pytest.approx(np.sort(r)[:29].mean())
    z = (r - r.mean()) / r.std()
    assert a.skew == pytest.approx((z**3).mean())
    assert a.kurtosis == pytest.approx((z**4).mean() - 3)
    levels = np.array(own.levels)
    assert a.drawdown.worst == pytest.approx((levels / np.maximum.accumulate(levels) - 1).min())
    assert a.sharpe == pytest.approx((a.annual_return - cash) / a.volatility)
    assert a.sortino == pytest.approx((a.annual_return - cash) / a.downside)
    assert a.calmar == pytest.approx(a.annual_return / -a.drawdown.worst)

    x = risk.against(own, market, a, theirs, cash)
    slope = np.polyfit(b, r, 1)[0]
    assert slope > 0.3 and x.beta == pytest.approx(slope)
    assert x.correlation == pytest.approx(np.corrcoef(r, b)[0, 1])
    assert x.tracking_error == pytest.approx((r - b).std(ddof=1) * sqrt(252))
    assert x.alpha == pytest.approx(a.annual_return - cash - slope * (theirs.annual_return - cash))
    assert x.information == pytest.approx(
        (a.annual_return - theirs.annual_return) / x.tracking_error
    )
    assert x.treynor == pytest.approx((a.annual_return - cash) / slope)
    assert x.up_capture == pytest.approx(r[b > 0].sum() / b[b > 0].sum())
    assert x.down_capture == pytest.approx(r[b < 0].sum() / b[b < 0].sum())
    roll = risk.rolling_volatility(own)
    assert len(roll) == n - 1 - 62 and roll[-1][0] == END
    assert roll[-1][1] == pytest.approx(r[-63:].std(ddof=1) * sqrt(252))


def test_the_holdings_add_up_to_the_portfolio() -> None:
    weights = [0.5, 0.3, 0.2]
    parts = [series(*walk(seed, 400, size=0.005 * seed)) for seed in (1, 2, 3)]
    whole = risk.combine(list(zip(weights, parts, strict=True)))
    total = risk.alone(whole, 0)
    matrix = np.array([p.returns for p in parts])
    w = np.array(weights)
    assert total.volatility == pytest.approx(sqrt(w @ np.cov(matrix) @ w * 252))
    rows = [
        risk.within(x, p, risk.alone(p, 0), whole, total)
        for x, p in zip(weights, parts, strict=True)
    ]
    assert sum(r.risk_share or 0 for r in rows) == pytest.approx(1)
    assert sum(r.risk_points or 0 for r in rows) == pytest.approx(total.volatility)
    assert sum(r.tail_share or 0 for r in rows) == pytest.approx(1)
    rest = np.array([0.5, 0.3]) / 0.8 @ matrix[:2]
    assert rows[2].volatility_without == pytest.approx(rest.std(ddof=1) * sqrt(252))
    np.testing.assert_allclose(np.array(risk.correlations(parts)), np.corrcoef(matrix))


def test_a_price_that_never_moves_has_no_ratios() -> None:
    flat, market = series(*[100.0] * 300), series(*walk(1, 300))
    a, b = risk.alone(flat, 0.02), risk.alone(market, 0.02)
    assert (a.volatility, a.sharpe, a.skew, a.kurtosis, a.calmar) == (0, None, None, None, None)
    x = risk.against(market, flat, b, a, 0.02)
    assert (x.beta, x.correlation, x.alpha, x.treynor) == (None, None, None, None)
    assert risk.correlations([flat, market])[0][1] is None
    alone = risk.within(1.0, flat, a, flat, a)
    assert (alone.risk_share, alone.tail_share, alone.volatility_without) == (None, None, None)


def test_no_yearly_figures_from_less_than_a_year() -> None:
    a = risk.alone(series(*walk(1, 200)), 0.02)
    assert (a.annual_return, a.sharpe, a.sortino, a.calmar) == (None, None, None, None)
    assert a.volatility > 0


# -- report and API --------------------------------------------------------------------

HOLDINGS = (
    "Security name,Symbol,Asset class,Currency,Quantity,Average cost ($),Market price ($),"
    "Book value ($),Market value ($)\n"
)


@pytest.fixture
def client(tmp_path: Path, fake_provider: FakeProvider) -> Iterator[TestClient]:
    settings = Settings(data_dir=tmp_path / "data", scheduler_enabled=False)
    with TestClient(create_app(settings, providers={"boc": fake_provider})) as test_client:
        yield test_client


def _store(client: TestClient) -> SeriesStore:
    return client.app.state.store  # type: ignore[attr-defined]


def _prices(
    client: TestClient,
    ticker: str,
    values: Sequence[float],
    end: date = END,
    kind: str = "ETF",
    currency: str = "CAD",
    sector: str = "",
) -> None:
    sid = f"{kind}:{ticker}"
    _store(client).add_series(
        SeriesDef(
            sid,
            "yfinance",
            ticker,
            ticker,
            kind="bars",
            currency=currency,
            attributes={"sector": sector} if sector else {},
        )
    )
    bars = [
        Bar(day, v, v, v, v, v, 1)
        for day, v in zip(weekdays(len(values), end), values, strict=True)
    ]
    _store(client).save(sid, FetchedSeries(bars=bars), "test", datetime.now(UTC))


def _hold(client: TestClient, **units: int) -> None:
    """At a broker's price of 100, used while the market's is older than the export."""
    rows = "".join(f"{s} INC,{s},Equity,CAD,{n},1,100,{n},{n * 100}\n" for s, n in units.items())
    name = f"account_details_9999_{date(2026, 5, 1):%d%m%Y}.csv"
    body = client.post(
        "/api/portfolio/import", json={"name": name, "content": HOLDINGS + rows}
    ).json()
    assert body["error"] is None


def _risk(client: TestClient, **params: Any) -> dict[str, Any]:
    response = client.get("/api/portfolio/risk", params=params)
    assert response.status_code == 200
    return response.json()


def _scaled(values: list[float], last: float) -> list[float]:
    return [v * last / values[-1] for v in values]


def _two(client: TestClient) -> None:
    """Worth 6,000 and 4,000."""
    _hold(client, AAA=60, BBB=40)
    _prices(client, "AAA.TO", _scaled(walk(1, 900), 100), kind="EQ", sector="Energy")
    _prices(client, "BBB.TO", _scaled(walk(2, 900), 100))
    _prices(client, "XEQT.TO", walk(3, 900))


def test_risk_page(client: TestClient) -> None:
    _two(client)
    _store(client).save(
        "RATE:CA.CORRA",
        FetchedSeries(observations=[Observation(d, 2.5) for d in weekdays(900)]),
        "test",
        datetime.now(UTC),
    )
    body = _risk(client, benchmark="all equity (xeqt)", window="1Y")
    assert body["left_out"] == [] and body["notes"] == [] and body["limit"] is None
    assert (body["start"], body["end"]) == ("2025-06-05", "2026-06-05")
    assert body["days"] == 261 and body["value"] == pytest.approx(10000)
    assert (body["cash_rate"], body["cash_source"]) == (pytest.approx(2.5), "CORRA")
    a, b = body["positions"]
    assert (a["symbol"], a["weight"], a["sector"], a["kind"]) == ("AAA", 60, "Energy", "EQ")
    assert (b["symbol"], b["weight"], b["sector"], b["kind"]) == ("BBB", 40, "", "ETF")
    assert a["within"]["risk_share"] + b["within"]["risk_share"] == pytest.approx(100)
    whole = body["portfolio"]
    assert whole["sharpe"] == pytest.approx((whole["annual_return"] - 2.5) / whole["volatility"])
    ones, twos = np.array(walk(1, 900)[-262:]), np.array(walk(2, 900)[-262:])
    r = 0.6 * (ones[1:] / ones[:-1] - 1) + 0.4 * (twos[1:] / twos[:-1] - 1)
    assert whole["volatility"] == pytest.approx(r.std(ddof=1) * sqrt(252) * 100)
    assert whole["total_return"] == pytest.approx((np.prod(1 + r) - 1) * 100)
    assert body["benchmark_name"] == "All equity (XEQT)" and body["benchmark_problem"] is None
    assert body["portfolio_against"]["beta"] is not None and a["against"]["beta"] is not None
    assert body["effective_holdings"] == pytest.approx(1 / (0.36 + 0.16))
    assert body["average_volatility"] > whole["volatility"]
    assert body["correlations"][0][1] == pytest.approx(body["average_correlation"])
    assert len(body["growth"]) == 262 and body["growth"][0]["value"] == 100
    assert len(body["volatility"]) == 261 - 62
    assert body["symbols"] == ["AAA.TO", "BBB.TO", "XEQT.TO"]


def test_past_falls_use_the_holdings_that_traded_then(client: TestClient) -> None:
    _two(client)  # prices from December 2022 on: only the last fall
    falls = {f["name"]: f for f in _risk(client, benchmark="All equity (XEQT)")["falls"]}
    old, last = falls["Covid"], falls["Tariffs of 2025"]
    assert (old["portfolio"], old["covered"], old["benchmark"]) == (None, 0, None)
    assert old["positions"] == {"AAA": None, "BBB": None}
    days = weekdays(900)
    i, j = days.index(date(2025, 2, 19)), days.index(date(2025, 4, 8))
    a, b, x = ((v[j] / v[i] - 1) * 100 for v in (walk(1, 900), walk(2, 900), walk(3, 900)))
    assert last["positions"] == {"AAA": pytest.approx(a), "BBB": pytest.approx(b)}
    assert last["portfolio"] == pytest.approx(0.6 * a + 0.4 * b)
    assert last["covered"] == pytest.approx(100) and last["benchmark"] == pytest.approx(x)


def test_part_of_the_portfolio_in_a_past_fall(client: TestClient) -> None:
    _hold(client, AAA=60, NEW=40)
    _prices(client, "AAA.TO", _scaled(walk(1, 900), 100))
    _prices(client, "NEW.TO", _scaled(walk(2, 100), 100))
    fall = _risk(client)["falls"][-1]
    assert fall["covered"] == pytest.approx(60) and fall["positions"]["NEW"] is None
    assert fall["portfolio"] == pytest.approx(fall["positions"]["AAA"])


def test_a_young_holding_cuts_the_window_until_left_out(client: TestClient) -> None:
    _two(client)
    _hold(client, AAA=60, BBB=40, NEW=10)
    _prices(client, "NEW.TO", [100.0 + n % 3 for n in range(100)])
    body = _risk(client, window="3Y")
    assert (
        body["limit"] == {"symbols": ["NEW"], "rate": None, "others": True} and body["days"] == 99
    )
    assert body["portfolio"]["sharpe"] is None  # under a year
    body = _risk(client, window="3Y", without=["NEW"])
    assert body["limit"] is None and body["days"] == 784
    (out,) = body["left_out"]
    assert (out["symbol"], out["by_user"], out["value"]) == ("NEW", True, pytest.approx(1000))
    assert sum(p["weight"] for p in body["positions"]) == pytest.approx(100)
    body = _risk(client, window="MAX", without=["NEW"])
    assert body["limit"]["symbols"] == ["AAA", "BBB"] and body["days"] == 899


def test_holdings_that_cannot_be_measured_are_listed(client: TestClient) -> None:
    _two(client)
    _hold(client, AAA=60, BBB=40, NONE=5, NEW=10, OLD=10)
    _prices(client, "NEW.TO", [100.0] * 60)
    _prices(client, "OLD.TO", [100.0] * 900, end=date(2026, 5, 20))
    body = _risk(client)
    reasons = {x["symbol"]: x["reason"] for x in body["left_out"]}
    assert "NONE.TO isn't in the database" in reasons["NONE"] and ".NE" in reasons["NONE"]
    assert reasons["NEW"] == "only 59 daily moves to measure; 60 are needed"
    assert reasons["OLD"] == "no prices since 2026-05-20"
    assert [p["symbol"] for p in body["positions"]] == ["AAA", "BBB"]
    assert "NONE.TO" in body["symbols"]


@pytest.mark.parametrize("units", [{"AAA": 60, "BBB": 40}, {"AAA": 30, "OLD": 30, "BBB": 40}])
def test_large_holdings_whose_prices_stopped_do_not_hide_the_rest(
    client: TestClient, units: dict[str, int]
) -> None:
    _hold(client, **units)
    _prices(client, "BBB.TO", _scaled(walk(2, 200), 100))
    for symbol in units.keys() - {"BBB"}:
        _prices(client, f"{symbol}.TO", _scaled(walk(1, 900), 100), end=date(2026, 2, 27))
    body = _risk(client, window="1Y")
    assert [p["symbol"] for p in body["positions"]] == ["BBB"]
    assert body["end"] == "2026-06-05" and body["days"] == 199
    assert {x["reason"] for x in body["left_out"]} == {"no prices since 2026-02-27"}


def test_new_holdings_do_not_push_out_the_old_one(client: TestClient) -> None:
    _hold(client, OLD=45, NEW=30, NEWER=25)
    _prices(client, "OLD.TO", _scaled(walk(1, 900), 100))
    _prices(client, "NEW.TO", _scaled(walk(2, 31), 100))
    _prices(client, "NEWER.TO", _scaled(walk(3, 30), 100))
    body = _risk(client)
    assert [p["symbol"] for p in body["positions"]] == ["OLD"] and body["days"] == 784
    assert [x["symbol"] for x in body["left_out"]] == ["NEWER", "NEW"]


def test_a_late_exchange_rate_is_not_blamed_on_the_prices(client: TestClient) -> None:
    _hold(client, USA=43, USB=32, CAN=25)
    for n, symbol in enumerate(("USA", "USB")):
        _prices(client, f"{symbol}.TO", _scaled(walk(n, 900), 70), currency="USD")
    _prices(client, "CAN.TO", _scaled(walk(5, 900), 100))
    _prices(client, "XEQT.TO", walk(3, 900), currency="USD")

    def rates(days: int, end: date = END) -> None:
        observed = [Observation(day, 1.4) for day in weekdays(days, end)]
        _store(client)._conn.execute("DELETE FROM observations WHERE series_id = 'FX:USDCAD'")
        fetched = FetchedSeries(observations=observed)
        _store(client).save("FX:USDCAD", fetched, "test", datetime.now(UTC))

    params = {"window": "MAX", "benchmark": "All equity (XEQT)"}
    assert _risk(client, without=["USA", "USB"], **params)["benchmark_problem"] == (
        "No exchange rate for USD"
    )
    rates(300)
    start = weekdays(300)[0].isoformat()
    body = _risk(client, **params)
    assert body["limit"] == {"symbols": ["USA", "USB"], "rate": "USD/CAD", "others": True}
    assert body["start"] == start
    by_symbol = {p["symbol"]: (p["first"], p["first_rate"]) for p in body["positions"]}
    assert by_symbol["USA"] == (start, "USD/CAD")
    assert by_symbol["CAN"] == (weekdays(900)[0].isoformat(), None)
    body = _risk(client, without=["USA", "USB"], **params)
    assert body["days"] == 899
    assert body["benchmark_problem"] == (
        f"All equity (XEQT) needs the USD/CAD rate, which starts on {start}"
    )
    rates(30)
    reasons = {x["symbol"]: x["reason"] for x in _risk(client)["left_out"]}
    assert "only 29 daily moves to measure, because the USD/CAD rate starts on" in reasons["USA"]
    rates(800, date(2025, 12, 31))  # stopped: only the benchmark needs it
    body = _risk(client, window="1Y", benchmark="All equity (XEQT)", without=["USA", "USB"])
    assert body["notes"][-1] == "No USD exchange rate since 2025-12-31"


def test_foreign_holdings_include_the_exchange_rate(client: TestClient) -> None:
    _hold(client, USA=10)
    values = walk(1, 300)
    _prices(client, "USA.TO", values, currency="USD")
    rates = [1.2 + 0.001 * (n % 7) for n in range(300)]
    observed = [Observation(d, v) for d, v in zip(weekdays(300), rates, strict=True)]
    assert "no exchange rate for USD" in _risk(client)["left_out"][0]["reason"]
    _store(client).save(
        "FX:USDCAD", FetchedSeries(observations=observed), "test", datetime.now(UTC)
    )
    body = _risk(client, window="MAX")
    total = values[-1] * rates[-1] / (values[0] * rates[0]) - 1
    assert body["portfolio"]["total_return"] == pytest.approx(total * 100)
    assert body["positions"][0]["currency"] == "USD" and "USDCAD" in body["symbols"]


def test_a_holiday_in_one_country_is_not_a_day_without_risk(client: TestClient) -> None:
    """The larger holding decides which days count; the other keeps its last price."""
    _hold(client, AAA=60, BBB=40)
    values = _scaled(walk(1, 300), 100)
    _prices(client, "AAA.TO", values)
    _prices(client, "BBB.TO", _scaled(walk(2, 300), 100))
    holiday = weekdays(300)[200]
    conn = _store(client)._conn
    conn.execute("DELETE FROM bars WHERE series_id = 'ETF:AAA.TO' AND bar_date = ?", [holiday])
    body = _risk(client, window="MAX")
    assert body["days"] == 298 and holiday.isoformat() not in {g["time"] for g in body["growth"]}
    a = body["positions"][0]["measures"]
    assert a["total_return"] == pytest.approx((values[-1] / values[0] - 1) * 100)


def test_a_benchmark_that_cannot_be_compared_says_why(client: TestClient) -> None:
    _hold(client, AAA=60)
    _prices(client, "AAA.TO", walk(1, 900))
    body = _risk(client, benchmark="All equity (XEQT)")
    assert body["benchmark_problem"] == "No prices stored yet for XEQT.TO"
    _prices(client, "XEQT.TO", walk(3, 300))
    body = _risk(client, benchmark="All equity (XEQT)")
    assert "has prices only since 2025-" in body["benchmark_problem"]
    assert body["benchmark"] is None and body["positions"][0]["against"] is None
    assert _risk(client)["benchmark_problem"] is None  # none asked for


def test_nothing_to_measure(client: TestClient) -> None:
    assert client.get("/api/portfolio/risk").status_code == 404
    _hold(client, AAA=60)
    body = _risk(client)
    assert body["portfolio"] is None and body["positions"] == [] and body["start"] is None
    assert body["symbols"] == ["AAA.TO"]
    assert client.get("/api/portfolio/risk", params={"window": "9Y"}).status_code == 422
