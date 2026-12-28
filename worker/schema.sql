DELETE FROM users
WHERE id = 'usr_1797928921002_a0ndn1';

UPDATE users
SET org_email = 'cis.technologies31@gmail.com',
    org_id = COALESCE(NULLIF(org_id, ''), 'org_cis_technologies'),
    updated_at = COALESCE(NULLIF(updated_at, ''), datetime('now'))
WHERE lower(email) = 'davidolufemik@gmail.com';

CREATE UNIQUE INDEX IF NOT EXISTS idx_users_email_lower ON users(lower(email));
