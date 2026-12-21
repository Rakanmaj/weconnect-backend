// A developer acknowledgment is an immutable audit event on their invoice.
export const payoutReceiptJoin = `LEFT JOIN LATERAL (
  SELECT max(a.created_at) AS developer_received_at FROM platform_audit a
  WHERE a.action='purchase.received' AND a.subject_id=i.id AND a.actor_id=m.developer_id
) receipt ON true`;
