-- Make reporting views respect the caller's RLS scope, including the OBS team boundary.
ALTER VIEW public.v_client_frequence SET (security_invoker = true);
ALTER VIEW public.v_evaluation_superviseurs_mensuelle SET (security_invoker = true);
ALTER VIEW public.v_taux_realisation_hebdomadaire SET (security_invoker = true);
ALTER VIEW public.v_taux_realisation_journalier SET (security_invoker = true);
ALTER VIEW public.grossiste_ventes_mensuelles SET (security_invoker = true);
