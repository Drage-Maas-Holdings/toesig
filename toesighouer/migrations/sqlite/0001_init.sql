-- Apps registered on this server, and the SHA-256 of each app's deploy token.
CREATE TABLE apps (
    name TEXT PRIMARY KEY NOT NULL CHECK (length(name) BETWEEN 1 AND 40),
    repo TEXT NOT NULL CHECK (length(repo) > 0),
    account TEXT NOT NULL CHECK (length(account) > 0),
    stack TEXT NOT NULL CHECK (stack IN ('seo', 'classic', 'api')),
    root TEXT NOT NULL CHECK (length(root) > 0),
    unit TEXT NOT NULL CHECK (length(unit) > 0),
    token_hash BLOB NOT NULL UNIQUE CHECK (length(token_hash) = 32)
) STRICT;
