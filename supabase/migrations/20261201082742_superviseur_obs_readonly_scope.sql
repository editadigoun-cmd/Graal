-- Dedicated observer identity and team-scoped read access.
CREATE OR REPLACE FUNCTION public.is_superviseur_obs()
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.profiles
    WHERE id = auth.uid() AND role = 'superviseur_obs'::public.user_role
  );
$$;

CREATE OR REPLACE FUNCTION public.is_vm_in_my_scope(target_vm uuid)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public
AS $$
  SELECT public.is_admin()
    OR target_vm = auth.uid()
    OR (
      (public.is_superviseur() OR public.is_superviseur_obs())
      AND EXISTS (
        SELECT 1 FROM public.profiles p
        WHERE p.id = target_vm
          AND p.equipe_id IN (SELECT public.supervised_equipe_ids())
      )
    );
$$;

-- Reuse the same row filters as supervisors, without granting any write access.
DO $$
DECLARE p record;
DECLARE new_qual text;
BEGIN
  FOR p IN
    SELECT schemaname, tablename, policyname, qual
    FROM pg_policies
    WHERE schemaname = 'public' AND cmd = 'SELECT'
      AND qual LIKE '%is_superviseur()%'
  LOOP
    new_qual := replace(p.qual, 'is_superviseur()', '(is_superviseur() OR public.is_superviseur_obs())');
    EXECUTE format('ALTER POLICY %I ON %I.%I USING (%s)', p.policyname, p.schemaname, p.tablename, new_qual);
  END LOOP;
END $$;

ALTER POLICY profiles_select ON public.profiles
USING (
  id = auth.uid()
  OR is_admin()
  OR ((NOT is_superviseur_obs()) AND role = ANY (ARRAY['superviseur'::public.user_role, 'admin'::public.user_role]))
  OR (
    (is_superviseur() OR is_superviseur_obs())
    AND equipe_id IN (SELECT supervised_equipe_ids())
  )
  OR (
    is_superviseur_obs()
    AND role = 'superviseur'::public.user_role
    AND EXISTS (
      SELECT 1 FROM public.superviseur_equipes se
      WHERE se.superviseur_id = profiles.id
        AND se.equipe_id IN (SELECT public.supervised_equipe_ids())
    )
  )
);

ALTER POLICY vad_duo_quotas_select ON public.vad_duo_quotas_mensuels
USING (
  superviseur_id = auth.uid() OR is_admin()
  OR (is_superviseur_obs() AND public.is_vm_in_my_scope(vm_id))
);

ALTER POLICY vad_duo_journaliers_select ON public.vad_duo_journaliers
USING (
  superviseur_id = auth.uid() OR is_admin()
  OR (is_superviseur_obs() AND public.is_vm_in_my_scope(vm_id))
);

ALTER POLICY pvs_select ON public.programmes_visites_superviseurs
USING (
  superviseur_id = auth.uid() OR is_admin()
  OR (is_superviseur_obs() AND EXISTS (
    SELECT 1 FROM public.superviseur_equipes se
    WHERE se.superviseur_id = programmes_visites_superviseurs.superviseur_id
      AND se.equipe_id IN (SELECT public.supervised_equipe_ids())
  ))
);

ALTER POLICY "supervisor own weekly report select" ON public.rapports_hebdomadaires_superviseurs
USING (
  superviseur_id = auth.uid() OR is_admin()
  OR (is_superviseur_obs() AND EXISTS (
    SELECT 1 FROM public.superviseur_equipes se
    WHERE se.superviseur_id = rapports_hebdomadaires_superviseurs.superviseur_id
      AND se.equipe_id IN (SELECT public.supervised_equipe_ids())
  ))
);

ALTER POLICY evaluations_superviseurs_select_scoped ON public.evaluations_superviseurs_mensuelles
USING (
  is_admin() OR superviseur_id = auth.uid()
  OR (is_superviseur_obs() AND EXISTS (
    SELECT 1 FROM public.superviseur_equipes se
    WHERE se.superviseur_id = evaluations_superviseurs_mensuelles.superviseur_id
      AND se.equipe_id IN (SELECT public.supervised_equipe_ids())
  ))
);

ALTER POLICY delais_mensuels_select ON public.delais_supplementaires_mensuels
USING (
  is_admin() OR (is_superviseur() AND superviseur_id = auth.uid())
  OR (is_superviseur_obs() AND EXISTS (
    SELECT 1 FROM public.superviseur_equipes se
    WHERE se.superviseur_id = delais_supplementaires_mensuels.superviseur_id
      AND se.equipe_id IN (SELECT public.supervised_equipe_ids())
  ))
);

ALTER POLICY vad_plans_select_management ON public.vad_plans_mensuels
USING (
  is_admin()
  OR is_superviseur()
  OR (is_superviseur_obs() AND equipe_id IN (SELECT public.supervised_equipe_ids()))
);

ALTER POLICY pvsl_select ON public.programme_visites_superviseur_lignes
USING (
  EXISTS (
    SELECT 1 FROM public.programmes_visites_superviseurs p
    WHERE p.id = programme_visites_superviseur_lignes.programme_id
      AND (
        p.superviseur_id = auth.uid()
        OR is_admin()
        OR (is_superviseur_obs() AND EXISTS (
          SELECT 1 FROM public.superviseur_equipes se
          WHERE se.superviseur_id = p.superviseur_id
            AND se.equipe_id IN (SELECT public.supervised_equipe_ids())
        ))
      )
  )
);

ALTER POLICY objectifs_superviseurs_select_scope ON public.objectifs_semaine_superviseurs
USING (
  superviseur_id = auth.uid()
  OR is_admin()
  OR is_vm_in_my_scope(superviseur_id)
  OR (is_superviseur_obs() AND EXISTS (
    SELECT 1 FROM public.superviseur_equipes se
    WHERE se.superviseur_id = objectifs_semaine_superviseurs.superviseur_id
      AND se.equipe_id IN (SELECT public.supervised_equipe_ids())
  ))
);

ALTER POLICY portefeuille_superviseurs_select ON public.portefeuille_superviseurs
USING (
  is_admin()
  OR superviseur_id = auth.uid()
  OR (is_superviseur_obs() AND EXISTS (
    SELECT 1 FROM public.superviseur_equipes se
    WHERE se.superviseur_id = portefeuille_superviseurs.superviseur_id
      AND se.equipe_id IN (SELECT public.supervised_equipe_ids())
  ))
);

-- Restrictive write guards: no INSERT, UPDATE, or DELETE for OBS, even when
-- another permissive policy would otherwise allow the operation.
DO $$
DECLARE t record;
DECLARE short_name text;
BEGIN
  FOR t IN
    SELECT schemaname, tablename FROM pg_tables
    WHERE schemaname = 'public' AND rowsecurity = true
  LOOP
    short_name := substr(md5(t.tablename), 1, 16);
    EXECUTE format(
      'CREATE POLICY %I ON %I.%I AS RESTRICTIVE FOR INSERT TO authenticated WITH CHECK (NOT public.is_superviseur_obs())',
      'obs_i_' || short_name, t.schemaname, t.tablename
    );
    EXECUTE format(
      'CREATE POLICY %I ON %I.%I AS RESTRICTIVE FOR UPDATE TO authenticated USING (NOT public.is_superviseur_obs()) WITH CHECK (NOT public.is_superviseur_obs())',
      'obs_u_' || short_name, t.schemaname, t.tablename
    );
    EXECUTE format(
      'CREATE POLICY %I ON %I.%I AS RESTRICTIVE FOR DELETE TO authenticated USING (NOT public.is_superviseur_obs())',
      'obs_d_' || short_name, t.schemaname, t.tablename
    );
  END LOOP;
END $$;

CREATE POLICY obs_storage_i ON storage.objects AS RESTRICTIVE
FOR INSERT TO authenticated WITH CHECK (NOT public.is_superviseur_obs());
CREATE POLICY obs_storage_u ON storage.objects AS RESTRICTIVE
FOR UPDATE TO authenticated USING (NOT public.is_superviseur_obs()) WITH CHECK (NOT public.is_superviseur_obs());
CREATE POLICY obs_storage_d ON storage.objects AS RESTRICTIVE
FOR DELETE TO authenticated USING (NOT public.is_superviseur_obs());


ALTER POLICY activites_animation_select ON public.activites_animation
USING (
  is_admin()
  OR superviseur_id = auth.uid()
  OR is_vm_in_my_scope(vm_id)
  OR (is_superviseur_obs() AND equipe_id IN (SELECT public.supervised_equipe_ids()))
);
