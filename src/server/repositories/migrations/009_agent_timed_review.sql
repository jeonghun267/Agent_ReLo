ALTER TABLE agent_runs ADD COLUMN timed_key TEXT;
CREATE UNIQUE INDEX agent_runs_timed_review
  ON agent_runs(owner_id, claim_id, started_by, timed_key) WHERE timed_key IS NOT NULL;

-- The language chosen when the user enables automatic runs. Older settings default to Korean.
ALTER TABLE users ADD COLUMN agent_auto_locale TEXT NOT NULL DEFAULT 'ko';
