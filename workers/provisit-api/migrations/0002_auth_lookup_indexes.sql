-- Reduce D1 row scans during sign-in by indexing normalized email lookups.
CREATE INDEX IF NOT EXISTS idx_auth_users_email_lower ON auth_users(lower(email));
