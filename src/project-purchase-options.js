// Read the optional flag safely while an existing database is being upgraded.
export const purchaseAlternativeFlag = "COALESCE((to_jsonb(o)->>'replaces_project_purchase')::boolean,false)";

export async function paidProjectHireEnabled(client) {
  const {rows:[{enabled}]} = await client.query(`SELECT EXISTS (
    SELECT 1 FROM information_schema.columns WHERE table_schema='public'
    AND table_name='hiring_offers' AND column_name='replaces_project_purchase') AS enabled`);
  return enabled;
}

export function activePurchaseAlternative(project) {
  return `SELECT o.id AS offer_id,o.status AS offer_status,c.id AS candidate_id,c.status AS candidate_status
    FROM hiring_offers o JOIN hiring_candidates c ON c.id=o.candidate_id
    WHERE c.project_id=${project} AND ${purchaseAlternativeFlag}
      AND (o.status='accepted' OR (o.status='sent' AND o.expires_at>NOW()))
    ORDER BY o.created_at DESC,o.id LIMIT 1`;
}
