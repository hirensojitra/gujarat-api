-- PostgreSQL schema for tracking poster downloads
CREATE TABLE IF NOT EXISTS KeySet (
  id SERIAL PRIMARY KEY,
  img_id VARCHAR(255) NOT NULL,
  keys_array JSONB NOT NULL
);

CREATE TABLE IF NOT EXISTS ValueSet (
  id SERIAL PRIMARY KEY,
  key_set_id INTEGER REFERENCES KeySet(id),
  value_data JSONB NOT NULL,
  timestamp TIMESTAMPTZ DEFAULT NOW()
);

-- Lookups filter on these columns (also created by the API on first use).
CREATE INDEX IF NOT EXISTS keyset_img_id_idx ON KeySet (img_id);
CREATE INDEX IF NOT EXISTS valueset_key_set_id_idx ON ValueSet (key_set_id);
