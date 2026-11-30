import { Router } from 'express';
import { authenticationRequired, roleRequired } from './auth.js';
import { fail, validId } from './errors.js';
import { readCompanyDelivery } from './project-delivery.js';

export function createAdminOperationsRouter(pool) {
  const router = Router();
  router.use(authenticationRequired(pool), roleRequired('admin'));

  router.get('/dashboard', async (_req, res) => {
    const { rows: [counts] } = await pool.query(`
      SELECT
        (SELECT count(*)::int FROM users WHERE role='developer' AND account_status='active') AS developers,
        (SELECT count(*)::int FROM users WHERE role='company' AND account_status='active') AS companies,
        (SELECT count(*)::int FROM account_verifications v JOIN users u ON u.id=v.user_id
         WHERE u.role='developer' AND v.status='verified') AS verified_developers,
        (SELECT count(*)::int FROM company_projects WHERE status IN ('active','matched')) AS active_projects,
        (SELECT count(*)::int FROM account_verifications WHERE status='pending') AS pending_verifications,
        (SELECT count(*)::int FROM phase_submissions WHERE status='submitted') AS submissions_pending,
        (SELECT count(*)::int FROM project_evaluations) AS evaluations_published,
        (SELECT count(*)::int FROM performance_badge_events WHERE action='award') AS badges_awarded`);
    res.json({ metrics: counts });
  });

  router.get('/projects', async (_req, res) => {
    const { rows } = await pool.query(`
      SELECT p.id, p.title, p.project_type, p.status, p.created_at::text,
        cp.company_name AS company,
        (SELECT count(*)::int FROM project_matches m WHERE m.project_id=p.id) AS match_count,
        (SELECT count(*)::int FROM project_matches m WHERE m.project_id=p.id AND m.status IN ('accepted','selected','hired')) AS active_developers,
        (SELECT count(*)::int FROM phase_submissions s
          JOIN project_matches m ON m.id=s.match_id WHERE m.project_id=p.id AND s.status='submitted') AS submissions_pending
      FROM company_projects p
      JOIN company_profiles cp ON cp.user_id=p.company_user_id
      ORDER BY p.created_at DESC
      LIMIT 500`);
    res.json({ items: rows });
  });

  router.get('/projects/:id', async (req, res) => {
    if (!validId(req.params.id)) fail(404, 'Project not found.');
    const { rows: [project] } = await pool.query(
      `SELECT p.*, cp.company_name FROM company_projects p
       JOIN company_profiles cp ON cp.user_id=p.company_user_id WHERE p.id=$1`,
      [req.params.id],
    );
    if (!project) fail(404, 'Project not found.');
    const delivery = await pool.connect().then(async client => {
      try {
        return await readCompanyDelivery(client, project);
      } finally {
        client.release();
      }
    });
    res.json(delivery);
  });

  return router;
}