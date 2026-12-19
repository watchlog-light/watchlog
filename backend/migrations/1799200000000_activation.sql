-- Up Migration
-- Activation (ADR-311): the first minutes of a Cloud account and the path each one takes.
-- New columns are nullable or have a default, and the new table is empty (ADR-107):
-- nothing existing changes. Community writes none of it.

-- Accounts: flags the Cloud admin's Paths uses to hide accounts by default. `disposable` is
-- set at sign-up from the list in assets/disposable-domains.txt; it never blocks a sign-up.
-- `test_account` is set by staff from the Paths page.
ALTER TABLE users ADD COLUMN disposable boolean NOT NULL DEFAULT false;
ALTER TABLE users ADD COLUMN test_account boolean NOT NULL DEFAULT false;

-- The lifecycle emails: "You haven't added anything yet" takes the place of "Need help
-- installing?" (no_data stays allowed: rows already sent keep their kind).
ALTER TABLE lifecycle_emails DROP CONSTRAINT IF EXISTS lifecycle_emails_kind_check;
ALTER TABLE lifecycle_emails ADD CONSTRAINT lifecycle_emails_kind_check CHECK (kind IN (
  'welcome', 'no_data', 'nothing_yet', 'first_alert', 'day3_tips', 'near_limit', 'beta_notice'
));

-- Emails a signed-in user asked for while installing: the steps, sent at once to them or to
-- a teammate, and the reminder sent about a day later if nothing has connected. The
-- recipient is kept only as an HMAC of the address (the one-per-recipient-per-day limit);
-- the address itself is never stored. Deleted with the funnel events after 180 days.
CREATE TABLE onboarding_emails (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES orgs (id) ON DELETE CASCADE,
  user_id uuid REFERENCES users (id) ON DELETE CASCADE,
  cluster_id uuid REFERENCES clusters (id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('steps', 'reminder')),
  recipient_hmac bytea,
  due_at timestamptz NOT NULL DEFAULT now(),
  sent_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX onboarding_emails_org_idx ON onboarding_emails (org_id, created_at);
CREATE INDEX onboarding_emails_recipient_idx ON onboarding_emails (recipient_hmac, created_at)
  WHERE recipient_hmac IS NOT NULL;
CREATE INDEX onboarding_emails_due_idx ON onboarding_emails (due_at)
  WHERE sent_at IS NULL;
ALTER TABLE onboarding_emails ENABLE ROW LEVEL SECURITY;
CREATE POLICY org_isolation ON onboarding_emails
  USING (org_id = nullif(current_setting('watchlog.org_id', true), '')::uuid)
  WITH CHECK (org_id = nullif(current_setting('watchlog.org_id', true), '')::uuid);

-- Down Migration
DROP TABLE IF EXISTS onboarding_emails;
ALTER TABLE lifecycle_emails DROP CONSTRAINT IF EXISTS lifecycle_emails_kind_check;
ALTER TABLE lifecycle_emails ADD CONSTRAINT lifecycle_emails_kind_check CHECK (kind IN (
  'welcome', 'no_data', 'first_alert', 'day3_tips', 'near_limit', 'beta_notice'
));
ALTER TABLE users DROP COLUMN IF EXISTS test_account;
ALTER TABLE users DROP COLUMN IF EXISTS disposable;
