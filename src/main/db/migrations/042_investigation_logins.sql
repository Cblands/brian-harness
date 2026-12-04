-- Migration 42: the AWS environments an investigation couldn't read because their SSO login had
-- expired (JSON array of {label, profile}); the On-call tab says so and offers the login.
ALTER TABLE investigations ADD COLUMN needs_login_json TEXT NOT NULL DEFAULT '[]';
