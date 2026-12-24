-- Details that only some asset classes have (exchange, sector, tenor, ...), as a JSON object.
-- domain/instruments.py says which class has which.
ALTER TABLE series_registry ADD COLUMN attributes TEXT DEFAULT '{}';

-- Tickers used to keep their exchange in the description.
UPDATE series_registry
SET attributes = CAST(json_object('exchange', description) AS TEXT), description = ''
WHERE provider = 'yfinance' AND description <> '';
