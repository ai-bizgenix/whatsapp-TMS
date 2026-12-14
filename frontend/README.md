This is a [Next.js](https://nextjs.org) project bootstrapped with [`create-next-app`](https://nextjs.org/docs/app/api-reference/cli/create-next-app).

## Getting Started

First, run the development server:

For this TMS workspace, use `npm run dev:local` from `frontend` and open
http://127.0.0.1:3010 by default. Set `PORT` in `frontend/.env` for the
frontend and in `backend/.env` for the API, which defaults to port 5010.
An existing process-level `PORT` takes precedence in either app.
`npm run dev:prepare` from `backend` creates `frontend/.env.local` without
overwriting an existing file. The frontend forwards `/api` requests to
`http://127.0.0.1:<PORT>/api` using `PORT` from `backend/.env`. After changing
the backend port, restart both development servers. For a production Next.js
build, rebuild the frontend to update its rewrites.
Set `TMS_API_UPSTREAM` for a separately hosted backend or when overriding the
backend port through its process environment. Existing frontend env files
that set `TMS_API_UPSTREAM` take precedence over automatic port detection.
Database credentials belong only in `backend/.env`.
See [the backend guide](../backend/README.md) for database configuration.
The isolated harness's loopback and preload settings still take precedence
when enabled.

```bash
npm run dev
# or
yarn dev
# or
pnpm dev
# or
bun dev
```

Open [http://localhost:3010](http://localhost:3010) with your browser to see the result.

You can start editing the page by modifying `app/page.tsx`. The page auto-updates as you edit the file.

This project uses [`next/font`](https://nextjs.org/docs/app/building-your-application/optimizing/fonts) to automatically optimize and load [Geist](https://vercel.com/font), a new font family for Vercel.

### Local Google Drive OAuth through ngrok

Set `TMS_DEV_TUNNEL_HOST=unwind-recall-turtle.ngrok-free.dev` in
`frontend/.env.local` to allow Next.js development assets on the tunnel host.
Keep both `NEXT_PUBLIC_API_BASE` and `NEXT_PUBLIC_API_URL` set to `/api`.
Include `https://unwind-recall-turtle.ngrok-free.dev` in the local backend
`CORS_ORIGINS`. Keep `GOOGLE_DRIVE_REDIRECT_URI` and the Google OAuth client
callback set to `https://unwind-recall-turtle.ngrok-free.dev/api/google-drive/callback`.

Restart the local backend and frontend after changing their settings. Start
the tunnel in a separate terminal using your existing ngrok agent configuration.

```bash
ngrok http 127.0.0.1:3010 --url https://unwind-recall-turtle.ngrok-free.dev --inspect=false
```

Open `https://unwind-recall-turtle.ngrok-free.dev/my-account` and sign in as
the designated Owner on that origin. Use **Connect Google Drive** there. Next.js
serves the page and forwards `/api` to the backend on port `5010`, so the
browser uses the same HTTPS host for the setup cookie and callback.

## Company creation browser test

With the development frontend running at `http://localhost:3010`, run
`node tests/company-creation.browser.mjs` from `frontend`. The test uses
headless Microsoft Edge and mocks API responses in the browser. Set
`TMS_BROWSER_PATH` to use a different Chromium executable. It checks phone and
desktop creation, validation, retries, organization setup, and PDF download.
The test writes screenshots and the sample PDF to a temporary directory.

## Learn More

To learn more about Next.js, take a look at the following resources:

- [Next.js Documentation](https://nextjs.org/docs) - learn about Next.js features and API.
- [Learn Next.js](https://nextjs.org/learn) - an interactive Next.js tutorial.

You can check out [the Next.js GitHub repository](https://github.com/vercel/next.js) - your feedback and contributions are welcome!

## Deploy on Vercel

The easiest way to deploy your Next.js app is to use the [Vercel Platform](https://vercel.com/new?utm_medium=default-template&filter=next.js&utm_source=create-next-app&utm_campaign=create-next-app-readme) from the creators of Next.js.

Check out our [Next.js deployment documentation](https://nextjs.org/docs/app/building-your-application/deploying) for more details.
