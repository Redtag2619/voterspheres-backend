CREATE TABLE pac_coverage_version(version integer PRIMARY KEY CHECK(version=1));
INSERT INTO pac_coverage_version VALUES(1);
CREATE TABLE pac_coverage_jobs(
 candidate_id text NOT NULL CHECK(candidate_id ~ '^[HS][A-Z0-9]{8}$'),cycle integer NOT NULL CHECK(cycle BETWEEN 2026 AND 2200 AND cycle%2=0),
 scan_id uuid NOT NULL, phase text NOT NULL DEFAULT 'committees' CHECK(phase IN ('committees','receipts','finished')),
 state jsonb NOT NULL DEFAULT '{}'::jsonb,cutoff date NOT NULL, pages integer NOT NULL DEFAULT 0,
 last_error text,updated_at timestamptz NOT NULL DEFAULT now(),next_due_at timestamptz,
 published_scan_id uuid,published_at timestamptz,PRIMARY KEY(candidate_id,cycle)
);
CREATE TABLE pac_coverage_records(
 scan_id uuid NOT NULL, record_id text NOT NULL,committee_id text NOT NULL,contributor_id text NOT NULL,
 contributor_name text NOT NULL,amount numeric(20,2) NOT NULL, digest text NOT NULL,payload jsonb NOT NULL,
 PRIMARY KEY(scan_id,record_id)
);
CREATE TABLE pac_coverage_publications(
 scan_id uuid PRIMARY KEY,candidate_id text NOT NULL,cycle integer NOT NULL,cutoff date NOT NULL,
 receipts jsonb NOT NULL,published_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX pac_coverage_records_scan ON pac_coverage_records(scan_id);

CREATE TABLE pac_coverage_scan_history(scan_id uuid PRIMARY KEY,candidate_id text NOT NULL,cycle integer NOT NULL,snapshot jsonb NOT NULL,archived_at timestamptz NOT NULL DEFAULT now());
