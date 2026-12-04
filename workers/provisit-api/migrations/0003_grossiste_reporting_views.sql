CREATE VIEW IF NOT EXISTS grossiste_ventes_journalieres AS
WITH ordered AS (
  SELECT
    s.id, s.grossiste_id, s.code_externe, s.produit_source, s.mois_reference,
    s.date_capture, s.cumul_mois, s.raw_row, s.created_at, m.produit_id,
    LAG(s.cumul_mois) OVER (
      PARTITION BY s.grossiste_id, s.code_externe, s.mois_reference
      ORDER BY s.date_capture
    ) AS cumul_precedent,
    LAG(s.date_capture) OVER (
      PARTITION BY s.grossiste_id, s.code_externe, s.mois_reference
      ORDER BY s.date_capture
    ) AS date_capture_precedente
  FROM grossiste_ventes_snapshots s
  LEFT JOIN mappings_produits_grossistes m
    ON m.grossiste_id = s.grossiste_id AND m.code_externe = s.code_externe
)
SELECT
  grossiste_id, code_externe, produit_id, produit_source, mois_reference,
  date_capture, date(date_capture, '-1 day') AS date_vente,
  cumul_mois AS cumul_capture, cumul_precedent, date_capture_precedente,
  CASE
    WHEN cumul_precedent IS NULL OR cumul_mois < cumul_precedent THEN NULL
    ELSE cumul_mois - cumul_precedent
  END AS ventes_intervalle,
  CASE
    WHEN cumul_precedent IS NULL OR cumul_mois < cumul_precedent
      OR date_capture_precedente <> date(date_capture, '-1 day') THEN NULL
    ELSE cumul_mois - cumul_precedent
  END AS ventes_jour_precedent,
  CASE
    WHEN cumul_precedent IS NULL THEN 'baseline'
    WHEN cumul_mois < cumul_precedent THEN 'cumul_decreased'
    WHEN date_capture_precedente <> date(date_capture, '-1 day') THEN 'capture_gap'
    ELSE 'calculated'
  END AS status
FROM ordered;

CREATE VIEW IF NOT EXISTS grossiste_ventes_mensuelles AS
WITH latest_approved AS (
  SELECT
    s.grossiste_id, s.code_externe, m.produit_id,
    s.mois_reference AS report_month,
    CAST(s.cumul_mois AS REAL) AS quantite_cumulee,
    s.created_at,
    ROW_NUMBER() OVER (
      PARTITION BY s.grossiste_id, s.code_externe, s.mois_reference
      ORDER BY s.date_capture DESC, s.created_at DESC, s.id DESC
    ) AS rn
  FROM grossiste_ventes_snapshots s
  JOIN mappings_produits_grossistes m
    ON m.grossiste_id = s.grossiste_id AND m.code_externe = s.code_externe
  WHERE s.cumul_mois IS NOT NULL
    AND (
      EXISTS (
        SELECT 1 FROM grossiste_capture_validations v
        WHERE v.grossiste_id = s.grossiste_id AND v.date_capture = s.date_capture
      )
      OR EXISTS (
        SELECT 1 FROM grossiste_sync_runs r
        WHERE r.grossiste_id = s.grossiste_id
          AND date(r.started_at, '+1 hour') = s.date_capture
          AND r.finished_at IS NOT NULL
          AND r.status IN ('success', 'needs_human')
      )
    )
)
SELECT grossiste_id, code_externe, produit_id, report_month, quantite_cumulee, created_at
FROM latest_approved WHERE rn = 1;

CREATE VIEW IF NOT EXISTS grossiste_stock_actuel AS
WITH latest AS (
  SELECT
    s.grossiste_id, s.code_externe, s.produit_id, s.designation_source,
    s.report_month, s.stock_quantity, s.order_quantity, s.created_at,
    ROW_NUMBER() OVER (
      PARTITION BY s.grossiste_id, s.code_externe
      ORDER BY s.created_at DESC, s.id DESC
    ) AS rn
  FROM grossiste_sales_snapshots s
  WHERE s.reviewed = 1
    AND (s.stock_quantity IS NOT NULL OR s.order_quantity IS NOT NULL)
)
SELECT grossiste_id, code_externe, produit_id, designation_source,
       report_month, stock_quantity, order_quantity, created_at
FROM latest WHERE rn = 1;

CREATE VIEW IF NOT EXISTS grossiste_stock_global_par_produit AS
SELECT
  produit_id,
  SUM(COALESCE(stock_quantity, 0)) AS stock_total,
  SUM(COALESCE(order_quantity, 0)) AS commandes_en_cours_total,
  COUNT(DISTINCT grossiste_id) AS nombre_grossistes,
  MAX(created_at) AS derniere_mise_a_jour
FROM grossiste_stock_actuel
WHERE produit_id IS NOT NULL
GROUP BY produit_id;
