import { Router } from 'express';
import { authenticationRequired, roleRequired } from './auth.js';
import { transaction } from './db.js';
import { fail } from './errors.js';
import { ensureDeveloperDossier, getCachedDossier } from './matching/dossier/store.js';

function evidenceBackedSuggestions(packet, profile) {
  const suggestions = [];
  const demonstrated = packet?.demonstrated?.skills || [];
  const claimed = profile.skills || [];
  const missing = demonstrated.filter(
    skill => !claimed.some(c => String(c).toLowerCase() === String(skill).toLowerCase()),
  );
  if (missing.length) {
    suggestions.push({
      field: 'skills',
      suggested_value: JSON.stringify([...new Set([...claimed, ...missing])]),
      original_value: JSON.stringify(claimed),
      evidence_keys: missing.map((_, i) => `demonstrated.skill:${i}`),
    });
  }
  if (demonstrated.length && (!profile.bio || profile.bio.length < 80)) {
    const bio =
      `Platform-verified strengths: ${demonstrated.slice(0, 6).join(', ')}. ` +
      `${packet.claimed?.yearsExperience ?? 0} years experience on ${packet.identity?.careerPath || profile.career_path || 'your path'}.`;
    suggestions.push({
      field: 'bio',
      suggested_value: bio.slice(0, 5000),
      original_value: profile.bio || '',
      evidence_keys: demonstrated.slice(0, 3).map((_, i) => `demonstrated.skill:${i}`),
    });
  }
  const assessments = packet?.demonstrated?.assessments || [];
  if (assessments[0] && (profile.career_goals || '').length < 40) {
    suggestions.push({
      field: 'career_goals',
      suggested_value: `Grow as a ${packet.identity?.careerPath || 'developer'} with verified delivery in ${demonstrated.slice(0, 3).join(', ') || 'core skills'}.`,
      original_value: profile.career_goals || '',
      evidence_keys: ['growth.assessment:0'],
    });
  }
  return suggestions;
}

async function loadDeveloperProfile(client, userId) {
  const { rows: [row] } = await client.query(
    `SELECT d.bio, d.skills, d.career_goals, d.preferred_position, d.career_path
     FROM developer_profiles d WHERE d.user_id = $1`,
    [userId],
  );
  return row || { bio: '', skills: [], career_goals: '', preferred_position: '', career_path: '' };
}

export async function generateProfileSuggestions(pool, developerId) {
  return transaction(pool, async client => {
    const profile = await loadDeveloperProfile(client, developerId);
    const cached = await getCachedDossier(client, developerId);
    let packet = cached?.packet;
    if (typeof packet === 'string') packet = JSON.parse(packet);
    if (!packet) {
      const dossier = await ensureDeveloperDossier(client, developerId);
      if (!dossier?.packet) fail(409, 'Complete verification and growth activities before generating suggestions.');
      packet = dossier.packet;
    }
    const items = evidenceBackedSuggestions(packet, profile);
    await client.query(`DELETE FROM profile_suggestions WHERE developer_id=$1 AND status='pending'`, [developerId]);
    const created = [];
    for (const item of items) {
      const { rows } = await client.query(
        `INSERT INTO profile_suggestions(developer_id,field,suggested_value,original_value,evidence_keys,source)
         VALUES($1,$2,$3,$4,$5,'evidence') RETURNING *`,
        [developerId, item.field, item.suggested_value, item.original_value, item.evidence_keys],
      );
      created.push(rows[0]);
    }
    return { items: created, message: created.length ? '' : 'No new suggestions from current evidence.' };
  });
}

export function createProfileSuggestionsRouter(pool) {
  const router = Router();
  router.use(authenticationRequired(pool), roleRequired('developer'));

  router.get('/', async (req, res) => {
    const { rows } = await pool.query(
      `SELECT id,field,suggested_value,original_value,evidence_keys,status,source,error_message,created_at,decided_at
       FROM profile_suggestions WHERE developer_id=$1 ORDER BY created_at DESC LIMIT 30`,
      [req.user.id],
    );
    res.json({ items: rows });
  });

  router.post('/generate', async (req, res) => {
    const result = await generateProfileSuggestions(pool, req.user.id);
    res.json(result);
  });

  router.post('/:id/decide', async (req, res) => {
    const accept = req.body?.accept === true;
    const result = await transaction(pool, async client => {
      const { rows: [row] } = await client.query(
        `SELECT * FROM profile_suggestions WHERE id=$1 AND developer_id=$2 FOR UPDATE`,
        [req.params.id, req.user.id],
      );
      if (!row) fail(404, 'Suggestion not found.');
      if (row.status !== 'pending') fail(409, 'This suggestion was already decided.');
      if (accept) {
        if (row.field === 'skills') {
          const skills = JSON.parse(row.suggested_value);
          await client.query('UPDATE developer_profiles SET skills=$2,updated_at=NOW() WHERE user_id=$1', [req.user.id, skills]);
        } else if (row.field === 'bio') {
          await client.query('UPDATE developer_profiles SET bio=$2,updated_at=NOW() WHERE user_id=$1', [req.user.id, row.suggested_value]);
        } else if (row.field === 'career_goals') {
          await client.query('UPDATE developer_profiles SET career_goals=$2,updated_at=NOW() WHERE user_id=$1', [req.user.id, row.suggested_value]);
        } else if (row.field === 'preferred_position') {
          await client.query('UPDATE developer_profiles SET preferred_position=$2,updated_at=NOW() WHERE user_id=$1', [req.user.id, row.suggested_value]);
        }
      }
      const status = accept ? 'accepted' : 'rejected';
      const { rows: [updated] } = await client.query(
        `UPDATE profile_suggestions SET status=$2,decided_at=NOW() WHERE id=$1 RETURNING *`,
        [row.id, status],
      );
      return updated;
    });
    res.json({ item: result });
  });

  return router;
}