/**
 * Schema migrations, applied in order. PRAGMA user_version records how many have run.
 * Never edit a shipped migration: append a new one.
 */
export const migrations: string[] = [
  /* 1: core schema */ `
  CREATE TABLE settings (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );

  CREATE TABLE sessions (
    id         TEXT PRIMARY KEY,          -- sha256 of the cookie token
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL
  );

  CREATE TABLE upload_tokens (
    id           INTEGER PRIMARY KEY,
    label        TEXT NOT NULL,
    hash         TEXT NOT NULL UNIQUE,    -- sha256 of the token; the token itself is shown once
    created_at   INTEGER NOT NULL,
    last_used_at INTEGER
  );

  CREATE TABLE personas (
    id            INTEGER PRIMARY KEY,
    name          TEXT NOT NULL,
    aliases       TEXT NOT NULL DEFAULT '[]',   -- JSON array
    sources       TEXT NOT NULL DEFAULT '[]',   -- JSON array of export formats
    profile       TEXT,                         -- JSON, see lib/profile.ts
    model         TEXT,                         -- last model picked in chat
    message_count INTEGER NOT NULL DEFAULT 0,
    example_count INTEGER NOT NULL DEFAULT 0,
    created_at    INTEGER NOT NULL,
    updated_at    INTEGER NOT NULL
  );

  -- parsed messages from bundles and pastes, kept so examples can be rebuilt
  CREATE TABLE messages (
    id         INTEGER PRIMARY KEY,
    persona_id INTEGER NOT NULL REFERENCES personas(id) ON DELETE CASCADE,
    chat       TEXT NOT NULL,
    seq        INTEGER NOT NULL,                -- order within the chat
    ts         TEXT,
    author     TEXT NOT NULL,
    text       TEXT NOT NULL,
    source     TEXT NOT NULL DEFAULT 'export' CHECK (source IN ('export', 'paste'))
  );
  CREATE INDEX messages_persona_chat ON messages(persona_id, chat, seq);

  CREATE TABLE examples (
    id         INTEGER PRIMARY KEY,
    persona_id INTEGER NOT NULL REFERENCES personas(id) ON DELETE CASCADE,
    chat       TEXT NOT NULL,
    pos        INTEGER NOT NULL,                -- turn index within the chat
    ts         TEXT,
    context    TEXT NOT NULL,                   -- JSON [{author, text}], oldest first
    reply      TEXT NOT NULL                    -- JSON [part, ...]
  );
  CREATE INDEX examples_persona ON examples(persona_id, chat, pos);

  -- rowid = examples.id
  CREATE VIRTUAL TABLE examples_fts USING fts5(
    last, context, reply, persona_id UNINDEXED,
    tokenize = 'unicode61 remove_diacritics 2'
  );

  CREATE TABLE chats (
    id         INTEGER PRIMARY KEY,
    persona_id INTEGER NOT NULL REFERENCES personas(id) ON DELETE CASCADE,
    title      TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL
  );

  CREATE TABLE chat_messages (
    id          INTEGER PRIMARY KEY,
    chat_id     INTEGER NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
    role        TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
    content     TEXT NOT NULL,
    model       TEXT,
    example_ids TEXT,                           -- JSON array, examples used for this reply
    created_at  INTEGER NOT NULL
  );
  CREATE INDEX chat_messages_chat ON chat_messages(chat_id, id);
  `,

  /* 2: persona photo for the halftone portrait (a small JPEG data URL, downscaled in the browser) */ `
  ALTER TABLE personas ADD COLUMN photo TEXT;
  `,

  /* 3: compacted chats: a running summary of the messages up to and including summary_upto */ `
  ALTER TABLE chats ADD COLUMN summary TEXT;
  ALTER TABLE chats ADD COLUMN summary_upto INTEGER NOT NULL DEFAULT 0;
  `,
];
