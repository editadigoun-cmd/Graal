-- Add the dedicated read-only observer role.
ALTER TYPE public.user_role ADD VALUE IF NOT EXISTS 'superviseur_obs';
