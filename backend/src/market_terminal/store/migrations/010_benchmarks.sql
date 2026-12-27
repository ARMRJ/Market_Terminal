-- Custom benchmarks for PORT's Performance page. Every saved version is kept: `saved_at`
-- says from when a mix was chosen, so results before it can be labelled as hindsight. The
-- newest version of a name is the one in use.
CREATE TABLE benchmarks (
    name       TEXT      NOT NULL,
    saved_at   TIMESTAMP NOT NULL,  -- UTC
    rebalance  TEXT      NOT NULL,  -- monthly, quarterly or yearly
    components TEXT      NOT NULL,  -- JSON: [{"symbol": "XIC.TO", "weight": 25}, ...], in percent
    PRIMARY KEY (name, saved_at)
);

-- Starting points; the user can change or delete them. The regional mix uses the weights
-- XEQT targets, so the two should track each other closely.
INSERT INTO benchmarks VALUES
    ('All equity (XEQT)', now() AT TIME ZONE 'UTC', 'quarterly', '[{"symbol": "XEQT.TO", "weight": 100}]'),
    ('80/20 (XGRO)', now() AT TIME ZONE 'UTC', 'quarterly', '[{"symbol": "XGRO.TO", "weight": 100}]'),
    ('60/40 (XBAL)', now() AT TIME ZONE 'UTC', 'quarterly', '[{"symbol": "XBAL.TO", "weight": 100}]'),
    ('Regional mix', now() AT TIME ZONE 'UTC', 'quarterly',
     '[{"symbol": "XIC.TO", "weight": 25}, {"symbol": "XUS.TO", "weight": 45}, {"symbol": "XEF.TO", "weight": 25}, {"symbol": "XEC.TO", "weight": 5}]');
