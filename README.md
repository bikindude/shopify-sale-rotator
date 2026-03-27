# Shopify Sale Rotator

A simple one-store Shopify pricing app that:

- rotates sale pricing on a daily or weekly schedule
- randomly picks products for sale
- calculates sale prices inside your chosen discount range
- keeps a snapshot of the original price and restores it on reset
- supports exclusions
- supports manual price locks for specific products or collections

## What this app is

This is the simplest working version:

- one Shopify store
- self-hosted Node app
- local SQLite database
- small browser dashboard

It is **not** a public Shopify App Store app and it is **not** embedded inside the Shopify admin.

## How Shopify login works in this version

This app supports both credential styles:

### Recommended for new Shopify custom apps
Use these two values from Shopify Dev Dashboard:

- `SHOPIFY_CLIENT_ID`
- `SHOPIFY_CLIENT_SECRET`

The app will automatically exchange those for a short-lived Admin API token and refresh it when needed.

### Older setup
If you already have an Admin API access token, you can still use:

- `SHOPIFY_ADMIN_ACCESS_TOKEN`

## Hosted setup

If you don't want this app running on your computer, host it on Render and keep it online there.

See `HOSTED_ON_RENDER.md`.
