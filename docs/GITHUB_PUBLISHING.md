# GitHub publishing setup

The integration uses a GitHub App and private repositories. The ability to create and push to these repositories is available on GitHub Free for personal accounts and organizations. See [GitHub pricing](https://github.com/pricing).

## Register the WeConnect app

Open [GitHub App settings](https://github.com/settings/apps/new) and register an app with a unique name.

- Use the WeConnect site URL as the homepage. Set the callback to `http://localhost:3000/api/github/callback` for local development. For a deployment, use its HTTPS app origin and the same callback path. Match `APP_URL` in `.env` to the frontend origin.
- Grant **Contents: Read and write**, **Repository creation: Read and write**, and **Members: Read-only** under organization permissions. GitHub includes metadata read access.
- Enable installations by other accounts if developers and companies will connect their own GitHub accounts. The installation and authorization steps run separately, and webhooks are optional.
- Create a client secret and generate a private key. Store the key in `backend/.local/github-app.pem`. Set `GITHUB_APP_ID`, `GITHUB_APP_SLUG`, `GITHUB_APP_CLIENT_ID`, `GITHUB_APP_CLIENT_SECRET`, and `GITHUB_APP_PRIVATE_KEY_FILE` in `backend/.env`. The slug appears in the app's installation URL.

GitHub uses an installation token for publishing and user authorization with PKCE to verify who connects an account. See [app registration](https://docs.github.com/en/apps/creating-github-apps/registering-a-github-app/registering-a-github-app) and [app permissions](https://docs.github.com/en/apps/creating-github-apps/registering-a-github-app/choosing-permissions-for-a-github-app).

Run [migration 021](../database/021_github_publishing.sql) on the WeConnect PostgreSQL database and restart Express after configuring its environment.

## Connect during signup

WeConnect offers GitHub setup after either signup form creates the account. Developers install the app on their personal account, and company owners install it on their organization. GitHub returns the user to this step, where they can continue to onboarding or verification. Users who skip setup can connect from Settings later.

## Publish from WeConnect

Each upload updates `weconnect-deliveries` and automatically merges the exact delivery commit into `main` in the private repository. This applies to milestones and purchased source. If the repository uses a different default branch and has no `main`, WeConnect creates `main` at the delivery commit. Submission links point to the uploaded snapshot. Each ZIP replaces the previous snapshot, so include all files you want to keep.

If GitHub blocks the merge, WeConnect leaves the delivery branch available and does not mark the upload successful. Resolve conflicts or check branch rules, then retry with the same ZIP. WeConnect never force-pushes to `main`.

- **Developer** opens an accepted assignment, installs the app on their personal GitHub account, then selects **Connect GitHub**. For each milestone, enter the summary, select a source ZIP, and choose **Push to GitHub & submit**. WeConnect reuses the assignment's private repository and links the submitted commit. Include a full source snapshot for each milestone. The limit is a 10 MB ZIP with up to 25 MB of extracted content.
- **Company owner or admin** opens **Payments** after a paid source purchase is confirmed. A GitHub organization owner installs the app on that organization and auth orizes it in the **Company GitHub** section. **Publish purchased source to GitHub** copies the most recent purchased milestone ZIP into a private organization repository. The **View purchased source** action also shows saved publication links.
- Review source within the permissions of the GitHub account that owns the repository. GitHub controls private repository membership. WeConnect uses its paid source entitlement when creating a company copy.
- Published source keeps the license included in the ZIP. When the ZIP has no project license, WeConnect adds a review-only source rights notice to the delivery commit. Separate project agreements and licenses still govern any rights they grant.

## Send milestone invitations

Apply migration `022_github_milestone_collaboration.sql` and set **Repository permissions → Administration → Read and write** in the GitHub App. Developers must accept the updated permissions for their installations. Company owners who connected before this migration can use **Reconnect GitHub** in Company Settings to designate the organization owner who will receive invitations.

Use **Send GitHub invite to company** on a submitted milestone. GitHub sends the invitation to that organization owner's personal account. Personal repositories give collaborators write access and allow them to keep a copy. For paid projects, the developer can invite the company before payment to a separate private repository created from that milestone version's submitted ZIP, with its license included. ZIP downloads through WeConnect and company-owned source exports still require a confirmed purchase. For other projects, the invitation grants access to the assignment repository, including its history and future deliveries.
