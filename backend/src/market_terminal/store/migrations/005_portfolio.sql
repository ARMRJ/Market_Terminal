-- Broker data (phase 6). Private: this database is gitignored and never leaves the machine.
-- Accounts are keyed by the last four digits of the broker account number; the full
-- number is never stored.

-- Every imported file, by the hash of its bytes; the original is archived under
-- data/imports so a bad parse can be re-run.
CREATE TABLE import_files (
    file_id     TEXT      PRIMARY KEY,  -- sha256 of the file's bytes
    account     TEXT      NOT NULL,
    kind        TEXT      NOT NULL,     -- 'transactions' or 'holdings'
    name        TEXT      NOT NULL,     -- file name as uploaded
    as_of       DATE,                   -- export date, from the file name
    rows        INTEGER   NOT NULL,     -- rows parsed
    added       INTEGER   NOT NULL,     -- rows new to the store
    imported_at TIMESTAMP NOT NULL
);

-- Cash and security movements, one row per broker line. txn_id is a hash of the row's
-- contents plus how many identical rows came before it in the same file, so re-importing
-- an overlapping export adds nothing while genuinely repeated rows are kept.
CREATE TABLE transactions (
    txn_id         TEXT    PRIMARY KEY,
    account        TEXT    NOT NULL,
    trade_date     DATE    NOT NULL,
    settle_date    DATE,
    kind           TEXT    NOT NULL,  -- buy, sell, reinvest, distribution, stock_dividend,
                                      -- fee, tax, deposit, withdrawal, interest, other
    symbol         TEXT,              -- null for cash-only rows
    description    TEXT    NOT NULL,
    quantity       DOUBLE  NOT NULL,  -- signed: + units in, - units out
    price          DOUBLE,
    price_currency TEXT    NOT NULL,
    amount         DOUBLE  NOT NULL,  -- signed settlement amount in the account currency
    currency       TEXT    NOT NULL,  -- the account currency
    activity       TEXT    NOT NULL,  -- the broker's own label, kept for audits
    file_id        TEXT    NOT NULL
);

-- What the broker said the account held on a date. The latest snapshot anchors positions
-- (the transaction history may be incomplete); later transactions roll it forward.
CREATE TABLE holdings (
    account      TEXT   NOT NULL,
    as_of        DATE   NOT NULL,
    symbol       TEXT   NOT NULL,
    name         TEXT   NOT NULL,
    asset_class  TEXT   NOT NULL,
    currency     TEXT   NOT NULL,
    quantity     DOUBLE NOT NULL,
    avg_cost     DOUBLE,
    book_value   DOUBLE NOT NULL,  -- account currency
    market_price DOUBLE,           -- in the security's own price currency
    market_value DOUBLE,           -- account currency
    file_id      TEXT   NOT NULL,
    PRIMARY KEY (account, as_of, symbol)
);

-- Per-symbol settings: which ticker prices it, in which currency. Filled with a guess on
-- import (Toronto for CAD, as-is for USD) and editable when the guess is wrong.
CREATE TABLE portfolio_symbols (
    symbol         TEXT PRIMARY KEY,
    quote_symbol   TEXT NOT NULL,
    price_currency TEXT NOT NULL,
    edited         BOOLEAN NOT NULL DEFAULT false  -- set by the user; imports don't overwrite
);

CREATE TABLE accounts (
    account  TEXT PRIMARY KEY,  -- last four digits
    name     TEXT NOT NULL,
    type     TEXT NOT NULL,     -- e.g. RRSP, TFSA, Margin; free text
    currency TEXT NOT NULL
);
