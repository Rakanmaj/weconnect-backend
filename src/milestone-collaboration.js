import { fail } from './errors.js';
import { readSourceZip } from './github-archive.js';
import { publishSource, reservePublication } from './github-publishing.js';

export async function milestoneShareTargets(client,item) {
  const {rows}=await client.query(`
    SELECT phase.id,phase.title,v.id AS version_id,v.repository_url,
      company.installation_id AS company_installation_id,company.github_login AS company_login,
      company.github_owner_id AS company_github_id,reviewer.github_user_id,
      developer.installation_id,developer.github_login,developer.github_owner_id,
      publication.repository_name,publication.github_repository_id,
      EXISTS(SELECT 1 FROM project_evidence_files f WHERE f.match_id=m.id
        AND f.milestone_id=phase.id AND f.submission_version_id=v.id AND f.mime_type='application/zip') AS has_archive
    FROM project_matches m
    JOIN company_projects p ON p.id=m.project_id
    JOIN project_milestones phase ON phase.project_id=p.id
    LEFT JOIN phase_submissions s ON s.milestone_id=phase.id AND s.match_id=m.id
    LEFT JOIN LATERAL (
      SELECT id,repository_url FROM project_submission_versions
      WHERE submission_id=s.id ORDER BY version DESC LIMIT 1
    ) v ON true
    LEFT JOIN github_connections company ON company.owner_id=p.company_user_id AND company.github_type='Organization'
    LEFT JOIN github_company_reviewers reviewer ON reviewer.company_id=company.owner_id
    LEFT JOIN github_connections developer ON developer.owner_id=m.developer_id AND developer.github_type='User'
    LEFT JOIN github_publications publication ON publication.kind='milestone'
      AND publication.subject_id=m.id AND publication.installation_id=developer.installation_id
      AND publication.last_commit IS NOT NULL
    WHERE m.id=$1
  `,[item.id]);
  const messages=new Map();
  for (const row of rows) {
    let reason=null;
    if (!row.version_id) reason='Submit this milestone before sending an invite.';
    else if (item.project_type==='paid' && !row.has_archive) reason='Submit a source ZIP with this milestone before sending a review invite.';
    else if (!row.installation_id) reason='Connect your GitHub account to send an invite.';
    else if (item.project_type!=='paid' && !belongsToPublication(row)) reason='This milestone needs a repository published by WeConnect.';
    else if (!row.github_user_id) reason='The company owner needs to connect GitHub in Company Settings.';
    messages.set(row.id,{...row,reason});
  }
  return messages;
}

function belongsToPublication(row) {
  if (!row.github_repository_id || !row.repository_url) return false;
  const prefix='https://github.com/'+row.github_login+'/'+row.repository_name+'/commit/';
  return row.repository_url.startsWith(prefix) && /^[a-f0-9]{40}$/i.test(row.repository_url.slice(prefix.length));
}

export async function milestoneShareTarget(client,item,milestoneId) {
  const target=(await milestoneShareTargets(client,item)).get(milestoneId);
  if (!target) fail(404,'Milestone not found.');
  if (target.reason) fail(409,target.reason);
  return target;
}

export function reservePaidMilestoneShare(pool,github,user,target) {
  return reservePublication(pool,github,user,'paid-milestone-share',target.version_id,target.title+'-review');
}

export async function inviteMilestoneCollaborator(client,github,user,item,target,expectedTarget,reservedConnection) {
  if (target.version_id!==expectedTarget.version_id || target.installation_id!==expectedTarget.installation_id ||
      target.company_installation_id!==expectedTarget.company_installation_id ||
      target.github_user_id!==expectedTarget.github_user_id) {
    fail(409,'The milestone or GitHub connection changed. Reload and try again.');
  }
  const reviewer=await github.companyReviewer({
    installation_id:target.company_installation_id,github_login:target.company_login,
    github_owner_id:target.company_github_id,github_user_id:target.github_user_id,
  });
  let publication=target;
  if (item.project_type==='paid') {
    const keys=[target.version_id,target.installation_id];
    const {rows:[reserved]}=await client.query(`SELECT repository_name,github_repository_id,last_commit
      FROM github_publications WHERE kind='paid-milestone-share' AND subject_id=$1 AND installation_id=$2 FOR UPDATE`,keys);
    if (!reserved) fail(409,'Retry the invitation to reserve its private repository.');
    publication=reserved;
    if (!reserved.last_commit) {
      const {rows:[archive]}=await client.query(`SELECT content FROM project_evidence_files
        WHERE match_id=$1 AND submission_version_id=$2 AND milestone_id=$3 AND mime_type='application/zip'
        ORDER BY (original_name='weconnect-source.zip') DESC, id LIMIT 1`,[item.id,target.version_id,target.id]);
      if (!archive) fail(409,'Submit a source ZIP with this milestone before sending a review invite.');
      const files=await readSourceZip(Buffer.from(archive.content));
      const published=await publishSource(client,github,user,'paid-milestone-share',target.version_id,
        reservedConnection,files,'WeConnect milestone review');
      publication={...reserved,github_repository_id:published.repositoryId};
    }
  }
  const status=await github.inviteCollaborator(target,publication,reviewer);
  return {status,login:reviewer.login};
}
