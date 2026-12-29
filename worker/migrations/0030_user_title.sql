-- A لقب: a short title a person sets for themselves, shown under their name in
-- a chat. Separate from about, which is the longer profile line, and nullable so
-- every existing account simply has none until it sets one.
ALTER TABLE users ADD COLUMN title TEXT;
