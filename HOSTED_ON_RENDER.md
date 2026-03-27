# Host this app on Render

This app can run on Render so it stays online all the time and does not depend on your computer being on.

## Important cost note

This version uses SQLite. Because of that, it needs a persistent disk.
Render says persistent disks are available on **paid** web services, and without a disk the local filesystem is temporary.

## What you need first

- A GitHub account
- A Render account
- A Shopify store
- Permission to create and install a custom app for your store

## 1) Put the code in GitHub

1. Create a new GitHub repository.
2. Upload the project files to that repository.
3. Confirm the repo contains `package.json`.

## 2) Create your Shopify custom app

1. In Shopify admin, go to **Settings > Apps**.
2. Click **Develop apps**.
3. Click **Build apps in Dev Dashboard**.
4. Create a new app.
5. In the app settings, add these scopes:
   - `read_products`
   - `write_products`
6. Release the app version.
7. Install the app to your store.
8. In the Dev Dashboard app settings, copy:
   - your **Client ID**
   - your **Client Secret**

## 3) Create the Render web service

1. In Render, click **New +**.
2. Choose **Web Service**.
3. Connect your GitHub repo.
4. Use these settings:
   - **Runtime:** Node
   - **Build Command:** `npm install`
   - **Start Command:** `npm start`

## 4) Attach a persistent disk

Set the disk mount path to:

`/opt/render/project/src/data`

That path is important because the app writes to `./data/app.db`.

## 5) Add environment variables

Add these in Render:

- `SHOPIFY_STORE_DOMAIN`
- `SHOPIFY_CLIENT_ID`
- `SHOPIFY_CLIENT_SECRET`
- `SHOPIFY_API_VERSION=2026-01`
- `APP_TIMEZONE=America/Denver`
- `DATABASE_PATH=./data/app.db`

## 6) Health check

Set the health check path to:

`/health`

## 7) Deploy

Create the service and wait for the first deploy to finish.

When it is live, open your Render URL and you should see the Sale Rotator dashboard.
