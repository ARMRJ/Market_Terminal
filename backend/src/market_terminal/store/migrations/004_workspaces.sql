-- The user's workspace (tabs, panels and each panel's settings), saved by the front end as
-- one JSON document it owns and versions. One row per workspace id ("default" for now).
CREATE TABLE workspaces (
    id         TEXT      PRIMARY KEY,
    version    INTEGER   NOT NULL,
    data       TEXT      NOT NULL,
    updated_at TIMESTAMP NOT NULL
);

-- Named watchlists, shared by every MON panel. Symbols are a JSON array of strings.
CREATE TABLE watchlists (
    name       TEXT      PRIMARY KEY,
    symbols    TEXT      NOT NULL,
    updated_at TIMESTAMP NOT NULL
);
