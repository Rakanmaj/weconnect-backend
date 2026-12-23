import { readFile } from 'node:fs/promises';
import { sign } from 'node:crypto';
import { fail } from './errors.js';

const encode = encodeURIComponent;
const gh = 'https://api.github.com';
const restrictedBranch = 'weconnect-deliveries';

export function createGitHubApi(config, fetcher=fetch) {
  const cfg=config.githubApp;
  const ready=Boolean(cfg?.id&&cfg.slug&&cfg.clientId&&cfg.clientSecret&&(cfg.privateKey||cfg.privateKeyFile)&&config.appUrl);
  const callbackUrl=ready?new URL('/api/github/callback',config.appUrl).href:null;

  async function request(url,{token,method='GET',body,signal,allowMissing=false,merge=false,collaboration=false}={}) {
    let response;
    try {
      response=await fetcher(url,{
        method,redirect:'error',signal:signal?AbortSignal.any([signal,AbortSignal.timeout(12000)]):AbortSignal.timeout(12000),
        headers:{
          Accept:'application/json',
          ...(url.startsWith(gh)?{'X-GitHub-Api-Version':'2026-03-10'}:{}),
          ...(token?{Authorization:'Bearer '+token}:{}),
          ...(body?{'Content-Type':'application/json'}:{}),
        },
        ...(body?{body:JSON.stringify(body)}:{}),
      });
    } catch {
      fail(503,'GitHub is temporarily unreachable. You can retry.');
    }
    if (response.status===404 && allowMissing) return null;
    if (response.status===204 && merge) return null;
    if (response.status===204 && collaboration) return {noContent:true};
    if (!response.ok) {
      if (response.status===429 || response.headers.get('x-ratelimit-remaining')==='0') fail(503,'GitHub is limiting requests. Try again shortly.');
      if (merge && [403,404,409,422].includes(response.status)) {
        fail(409,'GitHub saved the delivery branch but could not merge it into main. Check for conflicts or branch rules, then retry.');
      }
      if (collaboration && [403,404].includes(response.status)) {
        fail(403,'GitHub denied repository invitations. Approve Administration write access for the WeConnect App and check that it can access this repository.');
      }
      if (collaboration && response.status===422) {
        fail(409,'GitHub declined the invitation. Check the repository’s collaborator settings and try again.');
      }
      if (response.status===409||response.status===422) fail(409,'GitHub could not publish this version. Check the repository rules or retry.');
      if ([401,403,404].includes(response.status)) fail(403,'GitHub permission is unavailable. Check the app installation and repository access.');
      fail(503,'GitHub did not complete the request. Try again shortly.');
    }
    return response.json().catch(()=>fail(503,'GitHub returned an invalid response.'));
  }

  const fetchApi = (path,options) => request(gh+path,options);
  async function installationToken(installation,signal,repositoryId) {
    const now=Math.floor(Date.now()/1000);
    const header=Buffer.from(JSON.stringify({alg:'RS256',typ:'JWT'})).toString('base64url');
    const payload=Buffer.from(JSON.stringify({iat:now-30,exp:now+540,iss:String(cfg.id)})).toString('base64url');
    const content=header+'.'+payload;
    let signature;
    try {
      const privateKey = cfg.privateKey || await readFile(cfg.privateKeyFile);
      signature=sign('RSA-SHA256',Buffer.from(content),privateKey).toString('base64url');
    } catch {
      fail(503,'The WeConnect GitHub App signing key is unavailable.');
    }
    const result=await fetchApi('/app/installations/'+encode(installation)+'/access_tokens',{
      method:'POST',token:content+'.'+signature,signal,
      ...(repositoryId?{body:{repository_ids:[Number(repositoryId)]}}:{}),
    });
    if (!result.token) fail(503,'GitHub did not issue an installation token.');
    return result.token;
  }

  function authorizationUrl(state,challenge) {
    const url=new URL('https://github.com/login/oauth/authorize');
    url.search=new URLSearchParams({
      client_id:cfg.clientId,redirect_uri:callbackUrl,state,code_challenge:challenge,code_challenge_method:'S256',
    });
    return url.href;
  }

  async function connect(code,verifier,organization) {
    const result=await request('https://github.com/login/oauth/access_token',{
      method:'POST',body:{client_id:cfg.clientId,client_secret:cfg.clientSecret,code,redirect_uri:callbackUrl,code_verifier:verifier},
    });
    if (!result.access_token) fail(403,'GitHub authorization did not complete.');
    const options={token:result.access_token};
    const user=await fetchApi('/user',options);
    let installation;
    for (let page=1;page<=10&&!installation;page++) {
      const {installations}=await fetchApi('/user/installations?per_page=100&page='+page,options);
      installation=installations?.find(({account,suspended_at})=>!suspended_at&&(organization
        ?account?.type==='Organization'&&account.login.toLowerCase()===organization.toLowerCase()
        :account?.type==='User'&&account.id===user.id));
      if ((installations?.length||0)<100) break;
    }
    if (!installation) fail(403,'Install the WeConnect GitHub App on the selected account before connecting.');
    if (organization) {
      const membership=await fetchApi('/user/memberships/orgs/'+encode(installation.account.login),options);
      if (membership.state!=='active'||membership.role!=='admin') fail(403,'A GitHub organization owner must connect the company workspace.');
    }
    const permissions=installation.permissions||{};
    if (permissions.contents!=='write'||!(permissions.repository_creation==='write'||permissions.administration==='write')) {
      fail(403,'Grant the WeConnect GitHub App repository creation and contents write permissions.');
    }
    return {id:String(installation.id),accountId:String(installation.account.id),login:installation.account.login,
      type:installation.account.type,reviewerId:organization?String(user.id):null};
  }

  async function companyReviewer(company) {
    const signal=AbortSignal.timeout(15000);
    const token=await installationToken(company.installation_id,signal);
    const options={token,signal,allowMissing:true};
    const reviewer=await fetchApi('/user/'+encode(company.github_user_id),options);
    if (reviewer?.type!=='User' || String(reviewer.id)!==String(company.github_user_id)) {
      fail(409,'Ask the company owner to reconnect GitHub in Company Settings.');
    }
    const membership=await fetchApi('/orgs/'+encode(company.github_login)+'/memberships/'+encode(reviewer.login),options);
    if (membership?.state!=='active' || membership.role!=='admin' ||
        String(membership.organization?.id)!==String(company.github_owner_id) ||
        String(membership.user?.id)!==String(reviewer.id)) {
      fail(409,'The company’s GitHub account needs to be reconnected by a current organization owner.');
    }
    return {id:String(reviewer.id),login:reviewer.login};
  }

  async function inviteCollaborator(connection,publication,reviewer) {
    const signal=AbortSignal.timeout(15000);
    const token=await installationToken(connection.installation_id,signal,publication.github_repository_id);
    const options={token,signal,collaboration:true};
    const root='/repos/'+encode(connection.github_login)+'/'+encode(publication.repository_name);
    const repo=await fetchApi(root,options);
    if (!repo.private || String(repo.owner?.id)!==String(connection.github_owner_id) ||
        String(repo.id)!==String(publication.github_repository_id)) {
      fail(409,'WeConnect can only invite collaborators to the private repository it created for this delivery.');
    }
    if (reviewer.id===String(repo.owner.id)) return 'has-access';
    const collaboratorPath=root+'/collaborators/'+encode(reviewer.login);
    if (await fetchApi(collaboratorPath,{...options,allowMissing:true})) return 'has-access';
    for (let page=1;;page++) {
      const invitations=await fetchApi(root+'/invitations?per_page=100&page='+page,options);
      if (invitations.some(invite=>String(invite.invitee?.id)===reviewer.id)) return 'pending';
      if (invitations.length<100) break;
    }
    // GitHub only offers write access for collaborators on personal repositories.
    const result=await fetchApi(collaboratorPath,{
      ...options,method:'PUT',body:{},
    });
    return result.noContent?'has-access':'sent';
  }

  async function publish(connection,reservation,files,message) {
    const signal=AbortSignal.timeout(55000);
    const token=await installationToken(connection.installation_id,signal);
    const options={token,signal};
    const get=(path,allowMissing=false)=>fetchApi(path,{...options,allowMissing});
    const post=(path,body)=>fetchApi(path,{...options,method:'POST',body});
    const root='/repos/'+encode(connection.github_login)+'/'+encode(reservation.repository_name);
    const description='WeConnect source publication '+reservation.marker;
    let repo=await get(root,true);
    if (!repo&&!reservation.github_repository_id) {
      const path=connection.github_type==='Organization'?'/orgs/'+encode(connection.github_login)+'/repos':'/user/repos';
      repo=await post(path,{name:reservation.repository_name,description,private:true,auto_init:true});
    }
    if (!repo?.private || String(repo.owner?.id)!==String(connection.github_owner_id) ||
        (reservation.github_repository_id?String(repo.id)!==String(reservation.github_repository_id):repo.description!==description)) {
      fail(409,'WeConnect can publish only to the private repository reserved for this project.');
    }

    const treeEntries=[];
    for (const file of files) {
      const base={path:file.path,mode:'100644',type:'blob'};
      if (file.text===null) {
        const {sha}=await post(root+'/git/blobs',{content:file.content.toString('base64'),encoding:'base64'});
        treeEntries.push({...base,sha});
      } else {
        treeEntries.push({...base,content:file.text});
      }
    }
    const branchPath=root+'/git/ref/heads/'+restrictedBranch;
    const branch=await get(branchPath,true);
    const parent=branch||await get(root+'/git/ref/heads/'+encode(repo.default_branch),true);
    if (!parent?.object?.sha) fail(503,'GitHub is initializing the repository. Retry in a moment.');
    const head=await get(root+'/git/commits/'+encode(parent.object.sha));
    const tree=await post(root+'/git/trees',{tree:treeEntries});
    let sha=parent.object.sha;
    if (tree.sha!==head.tree?.sha) {
      ({sha}=await post(root+'/git/commits',{message,tree:tree.sha,parents:[sha]}));
    }
    if (!branch) await post(root+'/git/refs',{ref:'refs/heads/'+restrictedBranch,sha});
    else if (sha!==branch.object.sha) {
      await fetchApi(root+'/git/refs/heads/'+restrictedBranch,{...options,method:'PATCH',body:{sha,force:false}});
    }
    // Merge only the uploaded commit, even if another push moves the branch.
    // Retry the merge on unchanged ZIPs too, in case the previous merge failed.
    if (repo.default_branch!=='main' && !await get(root+'/git/ref/heads/main',true)) {
      await post(root+'/git/refs',{ref:'refs/heads/main',sha});
    } else {
      await fetchApi(root+'/merges',{
        ...options,method:'POST',merge:true,
        body:{base:'main',head:sha,commit_message:'Merge '+message+' into main'},
      });
    }
    return {repositoryId:String(repo.id),sha,url:'https://github.com'+root.slice('/repos'.length)+'/commit/'+sha};
  }

  return {
    ready,
    installUrl:ready?'https://github.com/apps/'+encode(cfg.slug)+'/installations/new':null,
    authorizationUrl,connect,publish,companyReviewer,inviteCollaborator,
  };
}
