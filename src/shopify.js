const { log } = require('./db');

const STORE_DOMAIN = process.env.SHOPIFY_STORE_DOMAIN;
const ACCESS_TOKEN = process.env.SHOPIFY_ADMIN_ACCESS_TOKEN || '';
const CLIENT_ID = process.env.SHOPIFY_CLIENT_ID || '';
const CLIENT_SECRET = process.env.SHOPIFY_CLIENT_SECRET || '';
const API_VERSION = process.env.SHOPIFY_API_VERSION || '2026-01';

let cachedToken = null;
let cachedTokenExpiresAt = 0;

function assertEnv() {
  if (!STORE_DOMAIN) {
    throw new Error('Missing SHOPIFY_STORE_DOMAIN in .env');
  }

  const hasDirectToken = Boolean(ACCESS_TOKEN);
  const hasClientCredentials = Boolean(CLIENT_ID && CLIENT_SECRET);

  if (!hasDirectToken && !hasClientCredentials) {
    throw new Error(
      'Missing Shopify credentials. Add either SHOPIFY_ADMIN_ACCESS_TOKEN or both SHOPIFY_CLIENT_ID and SHOPIFY_CLIENT_SECRET in .env'
    );
  }
}

async function getAccessToken() {
  assertEnv();

  if (ACCESS_TOKEN) {
    return ACCESS_TOKEN;
  }

  const now = Date.now();
  if (cachedToken && cachedTokenExpiresAt - now > 60 * 1000) {
    return cachedToken;
  }

  const url = `https://${STORE_DOMAIN}/admin/oauth/access_token`;
  const body = new URLSearchParams({
    client_id: CLIENT_ID,
    client_secret: CLIENT_SECRET,
    grant_type: 'client_credentials'
  });

  const response = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded'
    },
    body: body.toString()
  });

  if (!response.ok) {
    const text = await response.text();
    throw new Error(`Shopify token request failed (${response.status}): ${text}`);
  }

  const json = await response.json();
  if (!json.access_token) {
    throw new Error(`Shopify token response did not include an access token: ${JSON.stringify(json)}`);
  }

  cachedToken = json.access_token;
  const expiresInSeconds = Number(json.expires_in || 86399);
  cachedTokenExpiresAt = now + expiresInSeconds * 1000;
  return cachedToken;
}

async function shopifyGraphQL(query, variables = {}) {
  const token = await getAccessToken();
  const url = `https://${STORE_DOMAIN}/admin/api/${API_VERSION}/graphql.json`;
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Shopify-Access-Token': token
    },
    body: JSON.stringify({ query, variables })
  });

  if (!response.ok) {
    const text = await response.text();
    throw new Error(`Shopify request failed (${response.status}): ${text}`);
  }

  const json = await response.json();
  if (json.errors) {
    throw new Error(`Shopify GraphQL errors: ${JSON.stringify(json.errors)}`);
  }
  return json.data;
}

async function getShopInfo() {
  const query = `
    query ShopInfo {
      shop {
        name
        myshopifyDomain
        currencyCode
      }
    }
  `;
  const data = await shopifyGraphQL(query);
  return data.shop;
}

async function fetchAllProducts() {
  const query = `
    query ProductsPage($cursor: String) {
      products(first: 100, after: $cursor, query: "status:active") {
        pageInfo {
          hasNextPage
          endCursor
        }
        nodes {
          id
          title
          handle
          vendor
          productType
          tags
          collections(first: 50) {
            nodes {
              id
              handle
              title
            }
          }
          variants(first: 250) {
            nodes {
              id
              title
              price
              compareAtPrice
            }
          }
        }
      }
    }
  `;

  const products = [];
  let cursor = null;

  while (true) {
    const data = await shopifyGraphQL(query, { cursor });
    products.push(...data.products.nodes);

    if (!data.products.pageInfo.hasNextPage) {
      break;
    }
    cursor = data.products.pageInfo.endCursor;
  }

  return products;
}

async function updateProductVariants(productId, variants) {
  const mutation = `
    mutation BulkUpdateVariants($productId: ID!, $variants: [ProductVariantsBulkInput!]!) {
      productVariantsBulkUpdate(productId: $productId, variants: $variants) {
        product {
          id
          title
        }
        productVariants {
          id
          price
          compareAtPrice
        }
        userErrors {
          field
          message
        }
      }
    }
  `;

  const data = await shopifyGraphQL(mutation, { productId, variants });
  const payload = data.productVariantsBulkUpdate;

  if (payload.userErrors && payload.userErrors.length > 0) {
    throw new Error(`Variant update failed: ${JSON.stringify(payload.userErrors)}`);
  }

  return payload;
}

async function pingShopify() {
  try {
    const shop = await getShopInfo();
    log('info', `Connected to ${shop.name} (${shop.myshopifyDomain})`);
    return shop;
  } catch (error) {
    log('error', `Shopify connection failed: ${error.message}`);
    throw error;
  }
}

module.exports = {
  shopifyGraphQL,
  getShopInfo,
  fetchAllProducts,
  updateProductVariants,
  pingShopify
};
