-- Up Migration
-- OAuth 2.1 for the MCP server (ADR-274): Claude, ChatGPT and other assistants connect to
-- <public URL>/mcp by signing in, instead of pasting an API token. New tables and new
-- columns with defaults: existing tokens, the demo's public token and every token client
-- keep working, and there is nothing to do on existing installs (ADR-107).

-- The apps that may ask for access: registered by RFC 7591 (dcr) or described by a client
-- ID metadata document at an https URL (cimd), fetched and cached. Installation-wide, like
-- users: an app is not an org's data. A client never used is deleted after 30 days.
CREATE TABLE oauth_clients (
  id uuid PRIMARY KEY,
  -- DCR: `wlc_` + 128 random bits; CIMD: the document's https URL.
  client_id text NOT NULL UNIQUE CHECK (length(client_id) BETWEEN 1 AND 2048),
  kind text NOT NULL CHECK (kind IN ('dcr', 'cimd')),
  -- Cleaned and capped like cluster-supplied text (ADR-129): shown, never interpreted.
  client_name text CHECK (length(client_name) <= 100),
  client_uri text CHECK (length(client_uri) <= 2048),
  redirect_uris text[] NOT NULL CHECK (cardinality(redirect_uris) BETWEEN 1 AND 10),
  token_endpoint_auth_method text NOT NULL DEFAULT 'none' CHECK (
    token_endpoint_auth_method IN ('none', 'client_secret_post', 'client_secret_basic')
  ),
  -- SHA-256 of a DCR client's secret, when it asked for one; CIMD clients are public.
  client_secret_hash bytea CHECK (client_secret_hash IS NULL OR length(client_secret_hash) = 32),
  registered_ip inet,
  -- CIMD: the document is fetched again once this has passed (its Cache-Control).
  metadata_expires_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  -- An authorization or token request with this client; NULL: never used.
  last_used_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((token_endpoint_auth_method = 'none') = (client_secret_hash IS NULL)),
  CHECK (kind = 'dcr' OR client_secret_hash IS NULL)
);
CREATE INDEX oauth_clients_unused_idx ON oauth_clients (created_at) WHERE last_used_at IS NULL;
CREATE TRIGGER oauth_clients_set_updated_at BEFORE UPDATE ON oauth_clients
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- A grant (one app connected by one user in one org) is an api_tokens row of kind `oauth`:
-- it acts exactly as a read token of that user (scope, org, limits, the MCP call log,
-- revocation, removal with the user). It has no value of its own: its access and refresh
-- tokens are in oauth_tokens. It never counts toward the 10 personal tokens.
ALTER TABLE api_tokens
  ADD COLUMN kind text NOT NULL DEFAULT 'pat' CHECK (kind IN ('pat', 'oauth')),
  ADD COLUMN oauth_client_id uuid REFERENCES oauth_clients (id) ON DELETE CASCADE,
  -- The grant asked for offline_access: it gets refresh tokens.
  ADD COLUMN oauth_offline boolean NOT NULL DEFAULT false;
ALTER TABLE api_tokens ALTER COLUMN token_hash DROP NOT NULL;
ALTER TABLE api_tokens DROP CONSTRAINT api_tokens_prefix_check;
ALTER TABLE api_tokens ADD CONSTRAINT api_tokens_prefix_check
  CHECK (prefix ~ '^wl_(pat|oag)_[A-Za-z0-9_-]{4}$');
ALTER TABLE api_tokens ADD CONSTRAINT api_tokens_kind_check_shape CHECK (
  (kind = 'pat' AND token_hash IS NOT NULL AND oauth_client_id IS NULL AND prefix LIKE 'wl\_pat\_%')
  OR (kind = 'oauth' AND token_hash IS NULL AND oauth_client_id IS NOT NULL AND prefix LIKE 'wl\_oag\_%')
);
CREATE INDEX api_tokens_oauth_client_idx ON api_tokens (oauth_client_id)
  WHERE oauth_client_id IS NOT NULL;

-- Authorization codes: single use, 60 seconds, stored as SHA-256. A code used twice revokes
-- the grant its first use made (RFC 6749 §4.1.2).
CREATE TABLE oauth_codes (
  code_hash bytea PRIMARY KEY CHECK (length(code_hash) = 32),
  org_id uuid NOT NULL REFERENCES orgs (id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  client_id uuid NOT NULL REFERENCES oauth_clients (id) ON DELETE CASCADE,
  redirect_uri text NOT NULL,
  -- Whether the authorization request named redirect_uri (then the token request must too).
  redirect_uri_given boolean NOT NULL,
  code_challenge text NOT NULL CHECK (code_challenge ~ '^[A-Za-z0-9_-]{43}$'),
  scope text NOT NULL,
  resource text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  grant_id uuid REFERENCES api_tokens (id) ON DELETE SET NULL
);
CREATE INDEX oauth_codes_expires_at_idx ON oauth_codes (expires_at);
ALTER TABLE oauth_codes ENABLE ROW LEVEL SECURITY;
CREATE POLICY org_isolation ON oauth_codes
  USING (org_id = nullif(current_setting('watchlog.org_id', true), '')::uuid)
  WITH CHECK (org_id = nullif(current_setting('watchlog.org_id', true), '')::uuid);

-- Access tokens (1 hour) and refresh tokens (rotated on every use), opaque, stored as
-- SHA-256, bound to the resource they were issued for (RFC 8707). A rotated refresh token
-- keeps its row with used_at, so presenting it again revokes the whole grant.
CREATE TABLE oauth_tokens (
  id uuid PRIMARY KEY,
  org_id uuid NOT NULL,
  grant_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('access', 'refresh')),
  token_hash bytea NOT NULL UNIQUE CHECK (length(token_hash) = 32),
  resource text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  FOREIGN KEY (grant_id, org_id) REFERENCES api_tokens (id, org_id) ON DELETE CASCADE
);
CREATE INDEX oauth_tokens_grant_id_idx ON oauth_tokens (grant_id);
CREATE INDEX oauth_tokens_expires_at_idx ON oauth_tokens (expires_at);
ALTER TABLE oauth_tokens ENABLE ROW LEVEL SECURITY;
CREATE POLICY org_isolation ON oauth_tokens
  USING (org_id = nullif(current_setting('watchlog.org_id', true), '')::uuid)
  WITH CHECK (org_id = nullif(current_setting('watchlog.org_id', true), '')::uuid);
