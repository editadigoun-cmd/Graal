-- Indexes used by the VM daily-closure validation and idempotency checks.
-- Keep these targeted: each index improves a hot lookup while adding limited write overhead.
CREATE INDEX IF NOT EXISTS idx_programme_lignes_programme_jour
  ON programme_lignes(programme_id, jour);

CREATE INDEX IF NOT EXISTS idx_programme_jours_validation_programme_jour
  ON programme_jours_validation(programme_id, jour);

CREATE INDEX IF NOT EXISTS idx_visites_programme_ligne
  ON visites(programme_ligne_id);

CREATE INDEX IF NOT EXISTS idx_visites_reportees_programme_ligne
  ON visites_reportees(programme_ligne_id);

CREATE INDEX IF NOT EXISTS idx_visites_reportees_vm_semaine
  ON visites_reportees(vm_id, semaine_debut);

CREATE INDEX IF NOT EXISTS idx_visites_reportees_vm_jour_report
  ON visites_reportees(vm_id, jour_report);

CREATE INDEX IF NOT EXISTS idx_visite_manquante_motifs_programme_ligne
  ON visite_manquante_motifs(programme_ligne_id);

CREATE INDEX IF NOT EXISTS idx_clotures_journalieres_vm_jour
  ON clotures_journalieres(vm_id, jour);

CREATE INDEX IF NOT EXISTS idx_rapports_journaliers_vm_jour
  ON rapports_journaliers_vm(vm_id, jour);