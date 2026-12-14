# Restore the WeConnect demo

This PostgreSQL 18 archive captures the local demo's existing projects, matches, project invitations, and other saved workflow data. The archive includes the schema and data.

1. Create an empty local database named `weconnect_demo` in pgAdmin or with `createdb`.
2. From the backend repository, restore the archive with the PostgreSQL 18 client tools. Add your local host and username if your client requires them.

   ```sh
   pg_restore --exit-on-error --no-owner --no-privileges --dbname=weconnect_demo database/demo/weconnect-demo.pgdump
   ```

3. Copy `.env.example` to `.env`, set `DATABASE_URL` to your restored local database, and start the backend with `npm install` and `npm run dev`. Start the frontend from its repository with the same two commands. The site runs at `http://localhost:3000`.

Use the demo password `WeConnect2026!` for these local accounts.

| Role | Email |
| --- | --- |
| Company | `sarah@techflow.example.com` |
| Developer | `maya.khatib@example.com` |
| Administrator | `admin@weconnect.io` at `/admin/login` |

The archive uses demo sign-in credentials and omits live sessions, email tokens, queued mail, and private uploads. AI features use your own local Groq configuration from `.env.example`.

For a fresh presentation dataset, see the [presentation seed](../../docs/PRESENTATION_SEED.md).
