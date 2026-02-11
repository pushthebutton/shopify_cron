/**
 * Shopify Admin GraphQL API client.
 * Handles order queries with pagination.
 */

interface AccessTokenResponse {
  access_token: string;
  scope: string;
  expires_in: number;
}

/**
 * Fetches an access token using OAuth 2.0 client credentials grant.
 * Tokens are valid for 24 hours.
 */
export async function getAccessToken(
  shopDomain: string,
  clientId: string,
  clientSecret: string
): Promise<string> {
  const url = `https://${shopDomain}/admin/oauth/access_token`;

  const response = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      client_id: clientId,
      client_secret: clientSecret,
      grant_type: "client_credentials",
    }),
  });

  if (!response.ok) {
    const text = await response.text();
    throw new Error(`Failed to get access token (${response.status}): ${text}`);
  }

  const data = (await response.json()) as AccessTokenResponse;
  return data.access_token;
}

export interface ShopifyCustomer {
  id: string;
  legacyResourceId?: string | null;
}

export interface ShopifyLineItem {
  sku: string | null;
  title: string;
}

export interface ShopifyOrder {
  id: string;
  createdAt: string;
  updatedAt: string;
  customer: ShopifyCustomer | null;
  lineItems: {
    nodes: ShopifyLineItem[];
  };
}

export interface OrdersPageInfo {
  hasNextPage: boolean;
  endCursor: string | null;
}

export interface OrdersQueryResult {
  orders: ShopifyOrder[];
  pageInfo: OrdersPageInfo;
}

const ORDERS_QUERY = `
query OrdersUpdatedSince($query: String!, $first: Int!, $after: String) {
  orders(query: $query, first: $first, after: $after, sortKey: UPDATED_AT) {
    nodes {
      id
      createdAt
      updatedAt
      customer {
        id
        legacyResourceId
      }
      lineItems(first: 50) {
        nodes {
          sku
          title
        }
      }
    }
    pageInfo {
      hasNextPage
      endCursor
    }
  }
}
`;

/**
 * Executes a GraphQL query against Shopify Admin API.
 */
async function shopifyGraphQL<T>(
  shopDomain: string,
  token: string,
  apiVersion: string,
  query: string,
  variables: Record<string, unknown>
): Promise<T> {
  const url = `https://${shopDomain}/admin/api/${apiVersion}/graphql.json`;

  const response = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Shopify-Access-Token": token,
    },
    body: JSON.stringify({ query, variables }),
  });

  if (!response.ok) {
    const text = await response.text();
    throw new Error(`Shopify API error ${response.status}: ${text}`);
  }

  const json = (await response.json()) as { data?: T; errors?: unknown[] };

  if (json.errors && json.errors.length > 0) {
    throw new Error(`Shopify GraphQL errors: ${JSON.stringify(json.errors)}`);
  }

  if (!json.data) {
    throw new Error("Shopify GraphQL response missing data");
  }

  return json.data;
}

/**
 * Fetches a single page of orders updated since the given ISO datetime.
 */
export async function fetchOrdersPage(
  shopDomain: string,
  token: string,
  apiVersion: string,
  updatedSince: string,
  cursor?: string | null
): Promise<OrdersQueryResult> {
  const queryFilter = `updated_at:>=${updatedSince}`;

  const variables: Record<string, unknown> = {
    query: queryFilter,
    first: 50,
  };

  if (cursor) {
    variables.after = cursor;
  }

  const data = await shopifyGraphQL<{
    orders: {
      nodes: ShopifyOrder[];
      pageInfo: OrdersPageInfo;
    };
  }>(shopDomain, token, apiVersion, ORDERS_QUERY, variables);

  return {
    orders: data.orders.nodes,
    pageInfo: data.orders.pageInfo,
  };
}

/**
 * Generator that yields all orders updated since the given datetime.
 * Handles pagination automatically.
 */
export async function* fetchAllOrdersSince(
  shopDomain: string,
  token: string,
  apiVersion: string,
  updatedSince: string,
  maxPages = Infinity
): AsyncGenerator<ShopifyOrder, void, unknown> {
  let cursor: string | null = null;
  let hasMore = true;
  let pages = 0;

  while (hasMore && pages < maxPages) {
    const result = await fetchOrdersPage(
      shopDomain,
      token,
      apiVersion,
      updatedSince,
      cursor
    );
    pages++;

    for (const order of result.orders) {
      yield order;
    }

    hasMore = result.pageInfo.hasNextPage;
    cursor = result.pageInfo.endCursor;
  }
}

/**
 * Extracts the numeric ID from a Shopify GID.
 * e.g., "gid://shopify/Order/12345" -> "12345"
 * Returns the full GID if parsing fails.
 */
export function extractIdFromGid(gid: string): string {
  const match = gid.match(/\/(\d+)$/);
  return match ? match[1] : gid;
}

/**
 * Extracts customer ID from order, preferring legacyResourceId.
 * Returns null for guest checkouts or missing customer data.
 */
export function extractCustomerId(customer: ShopifyCustomer | null): string | null {
  if (!customer) return null;

  if (customer.legacyResourceId) {
    return customer.legacyResourceId;
  }

  if (customer.id) {
    return extractIdFromGid(customer.id);
  }

  return null;
}
