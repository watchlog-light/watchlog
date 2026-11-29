-- Up Migration
-- Client addresses for Nginx monitoring (ADR-251): the org chooses whether the agents send the
-- busiest client addresses as they are ('on', the default), shortened to their /24 or /48
-- network ('shorten'), or not at all ('off'). The agents read it from the heartbeat's answer.
ALTER TABLE orgs
  ADD COLUMN nginx_client_addresses text NOT NULL DEFAULT 'on'
  CONSTRAINT orgs_nginx_client_addresses_check CHECK (nginx_client_addresses IN ('on', 'shorten', 'off'));

-- Down Migration
ALTER TABLE orgs DROP COLUMN nginx_client_addresses;
