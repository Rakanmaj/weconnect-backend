import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { mkdtemp, writeFile, unlink, rmdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createGitHubApi } from '../src/github-api.js';

let dir, privateKeyFile;
before(async () => {
  dir = await mkdtemp(join(tmpdir(), 'weconnect-github-'));
  privateKeyFile = join(dir, 'test.pem');
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  await writeFile(privateKeyFile, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
});
after(async () => {
  await unlink(privateKeyFile);
  await rmdir(dir);
});

const delivery = '/git/ref/heads/weconnect-deliveries';
const connection = { installation_id: '1', github_login: 'dev', github_owner_id: '2', github_type: 'User' };
const reservation = { repository_name: 'project', github_repository_id: '3' };

function fixture({ branch = 'previous', unchanged = false, mergeStatus = 201, defaultBranch = 'main' } = {}) {
  const writes = [];
  const api = createGitHubApi({ githubApp: { id: '42', privateKeyFile } }, async (url, init) => {
    const path = new URL(url).pathname.replace(/^\/repos\/dev\/project/, '');
    if (path === '/app/installations/1/access_tokens') return Response.json({ token: 'test' });
    if (init.method !== 'GET') writes.push([init.method, path, JSON.parse(init.body)]);
    if (!path) return Response.json({ private: true, owner: { id: 2 }, id: 3, default_branch: defaultBranch });
    if (path === delivery && branch) return Response.json({ object: { sha: branch } });
    if (path === '/git/ref/heads/' + defaultBranch) return Response.json({ object: { sha: 'base' } });
    if (path.startsWith('/git/ref/')) return new Response(null, { status: 404 });
    if (path === '/git/commits/' + (branch || 'base')) return Response.json({ tree: { sha: unchanged ? 'snapshot' : 'old' } });
    if (path === '/git/trees') return Response.json({ sha: 'snapshot' });
    if (path === '/git/commits') return Response.json({ sha: 'uploaded' });
    if (path.startsWith('/git/refs')) return Response.json({});
    if (path === '/merges') return mergeStatus === 201
      ? Response.json({ sha: 'merged' }, { status: 201 })
      : new Response(null, { status: mergeStatus });
    throw new Error('Unexpected GitHub request');
  });
  const publish = () => api.publish(connection, reservation, [{ path: 'index.html', text: 'demo' }], 'Milestone');
  return { publish, writes };
}

for (const branch of [null, 'previous']) {
  test('automatically merges the exact ' + (branch ? 'updated' : 'first') + ' delivery into main', async () => {
    const { publish, writes } = fixture({ branch });
    const result = await publish();
    assert.equal(result.sha, 'uploaded');
    assert.equal(writes[1][2].parents[0], branch || 'base');
    assert.deepEqual(writes.slice(2), [
      branch ? ['PATCH', '/git/refs/heads/weconnect-deliveries', { sha: 'uploaded', force: false }]
        : ['POST', '/git/refs', { ref: 'refs/heads/weconnect-deliveries', sha: 'uploaded' }],
      ['POST', '/merges', { base: 'main', head: 'uploaded', commit_message: 'Merge Milestone into main' }],
    ]);
  });
}

test('retries an unchanged upload without duplicating its commit and accepts already merged', async () => {
  const { publish, writes } = fixture({ unchanged: true, mergeStatus: 204 });
  assert.equal((await publish()).sha, 'previous');
  assert.deepEqual(writes.map(([, path]) => path), ['/git/trees', '/merges']);
  assert.equal(writes.at(-1)[2].head, 'previous');
});

test('a conflict or protected branch prevents a successful publication', async () => {
  for (const mergeStatus of [409, 403, 422]) {
    const { publish } = fixture({ mergeStatus });
    await assert.rejects(publish(), { status: 409, message: /could not merge it into main/ });
  }
});

test('creates main at the delivery commit if only a different default branch exists', async () => {
  const { publish, writes } = fixture({ branch: null, defaultBranch: 'trunk' });
  await publish();
  assert.deepEqual(writes.at(-1), ['POST', '/git/refs', { ref: 'refs/heads/main', sha: 'uploaded' }]);
});

test('invites the verified company owner and does not resend a pending invite', async () => {
  let pending=false, requests=0;
  const api=createGitHubApi({githubApp:{id:'42',privateKeyFile}},async(url,init)=>{
    const path=new URL(url).pathname;
    if (path.endsWith('/access_tokens')) return Response.json({token:'test'});
    if (path==='/user/8') return Response.json({id:8,type:'User',login:'company-owner'});
    if (path==='/orgs/company/memberships/company-owner') {
      return Response.json({state:'active',role:'admin',user:{id:8},organization:{id:9}});
    }
    if (path==='/repos/dev/project') return Response.json({private:true,owner:{id:2},id:3});
    if (path==='/repos/dev/project/invitations') return Response.json(pending?[{invitee:{id:8}}]:[]);
    if (path==='/repos/dev/project/collaborators/company-owner') {
      if (init.method==='GET') return new Response(null,{status:404});
      assert.equal(init.method,'PUT');
      requests++;
      pending=true;
      return Response.json({id:10},{status:201});
    }
    throw new Error('Unexpected GitHub request');
  });
  const reviewer=await api.companyReviewer({installation_id:'7',github_login:'company',github_owner_id:'9',github_user_id:'8'});
  assert.equal(await api.inviteCollaborator(connection,reservation,reviewer),'sent');
  assert.equal(await api.inviteCollaborator(connection,reservation,reviewer),'pending');
  assert.equal(requests,1);
});
