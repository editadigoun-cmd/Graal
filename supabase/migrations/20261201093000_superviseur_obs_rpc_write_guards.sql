-- Harden the observer role against SECURITY DEFINER RPCs and legacy VAD actions.
ALTER POLICY visites_reportees_select_own ON public.visites_reportees
USING (
  vm_id = auth.uid()
  OR is_admin()
  OR is_superviseur()
  OR (is_superviseur_obs() AND public.is_vm_in_my_scope(vm_id))
);

CREATE OR REPLACE FUNCTION public.reject_superviseur_obs_write()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF public.is_superviseur_obs() THEN
    RAISE EXCEPTION 'Le compte Superviseur OBS est en lecture seule.'
      USING ERRCODE = '42501';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;

DO $$
DECLARE t record;
BEGIN
  FOR t IN SELECT schemaname, tablename FROM pg_tables WHERE schemaname = 'public'
  LOOP
    IF NOT EXISTS (
      SELECT 1 FROM pg_trigger
      WHERE tgrelid = format('%I.%I', t.schemaname, t.tablename)::regclass
        AND tgname = 'obs_write_guard' AND NOT tgisinternal
    ) THEN
      EXECUTE format(
        'CREATE TRIGGER obs_write_guard BEFORE INSERT OR UPDATE OR DELETE ON %I.%I FOR EACH ROW EXECUTE FUNCTION public.reject_superviseur_obs_write()',
        t.schemaname, t.tablename
      );
    END IF;
  END LOOP;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgrelid = 'storage.objects'::regclass
      AND tgname = 'obs_write_guard' AND NOT tgisinternal
  ) THEN
    CREATE TRIGGER obs_write_guard
    BEFORE INSERT OR UPDATE OR DELETE ON storage.objects
    FOR EACH ROW EXECUTE FUNCTION public.reject_superviseur_obs_write();
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.activate_vad_session(p_session_id uuid)
RETURNS public.vad_duo_sessions
LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE s public.vad_duo_sessions;
BEGIN
  IF auth.uid() IS NULL OR NOT (public.is_admin() OR public.is_superviseur()) THEN
    RAISE EXCEPTION 'Action réservée aux superviseurs et administrateurs.' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO s FROM public.vad_duo_sessions WHERE id = p_session_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'VAD introuvable'; END IF;
  IF s.superviseur_id <> auth.uid() AND NOT public.is_admin() THEN
    RAISE EXCEPTION 'Action non autorisée' USING ERRCODE = '42501';
  END IF;
  IF s.jour <> current_date THEN RAISE EXCEPTION 'Le VAD ne peut être activé que le jour prévu'; END IF;
  IF s.statut NOT IN ('PROGRAMME','PLANIFIE') THEN RAISE EXCEPTION 'VAD déjà activé ou clôturé'; END IF;
  UPDATE public.vad_duo_sessions SET statut = 'EN_COURS', active_at = now()
  WHERE id = p_session_id RETURNING * INTO s;
  RETURN s;
END;
$$;

CREATE OR REPLACE FUNCTION public.finish_vad_session(p_session_id uuid)
RETURNS public.vad_duo_sessions
LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE s public.vad_duo_sessions;
BEGIN
  IF auth.uid() IS NULL OR NOT (public.is_admin() OR public.is_superviseur()) THEN
    RAISE EXCEPTION 'Action réservée aux superviseurs et administrateurs.' USING ERRCODE = '42501';
  END IF;
  UPDATE public.vad_duo_sessions
  SET statut = 'TERMINE', ended_at = now()
  WHERE id = p_session_id AND statut = 'EN_COURS'
    AND (superviseur_id = auth.uid() OR public.is_admin())
  RETURNING * INTO s;
  IF NOT FOUND THEN RAISE EXCEPTION 'VAD non actif ou hors de votre périmètre'; END IF;
  RETURN s;
END;
$$;
