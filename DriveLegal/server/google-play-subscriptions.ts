import crypto from "crypto";
import type { Express, Request, Response as ExpressResponse } from "express";

import {
  planFromProductId,
  type SubscriptionPlan,
} from "../lib/subscription-products";
import { query } from "./db";
import type { ValidatedSubscriptionState } from "./apple-subscriptions";

type QueryFn = typeof query;
type SubscriptionStatus = "trial" | "active" | "expired" | "cancelled";

type GooglePlaySubscriptionResponse = {
  kind?: string;
  subscriptionState?: string;
  latestOrderId?: string;
  acknowledgementState?: string;
  lineItems?: Array<{
    productId?: string;
    expiryTime?: string;
    offerDetails?: {
      basePlanId?: string;
      offerId?: string;
    };
  }>;
};

type GooglePlayNotificationPayload = {
  packageName?: string;
  subscriptionNotification?: {
    notificationType?: number;
    purchaseToken?: string;
    subscriptionId?: string;
  };
  testNotification?: {
    version?: string;
  };
};

const GOOGLE_PLAY_PACKAGE_NAME = "com.drivelegal.app";
const GOOGLE_PLAY_SCOPE = "https://www.googleapis.com/auth/androidpublisher";
const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";

let cachedAccessToken: { token: string; expiresAt: number } | null = null;

export async function validateSubscriptionWithGooglePlay(
  purchaseToken: string,
): Promise<ValidatedSubscriptionState> {
  const packageName = getGooglePlayPackageName();
  const accessToken = await getGooglePlayAccessToken();
  const response = await fetch(
    `https://androidpublisher.googleapis.com/androidpublisher/v3/applications/${encodeURIComponent(
      packageName,
    )}/purchases/subscriptionsv2/tokens/${encodeURIComponent(purchaseToken)}`,
    {
      headers: {
        Authorization: `Bearer ${accessToken}`,
      },
    },
  );

  if (response.status === 404) {
    return expiredGoogleState(purchaseToken);
  }

  if (!response.ok) {
    const bodyText = await response.text();
    console.error("[GooglePlaySubscription] Lookup failed", {
      status: response.status,
      bodyText,
      purchaseToken: maskValue(purchaseToken),
    });
    throw new Error(
      `Google Play subscription lookup failed with status ${response.status}`,
    );
  }

  const payload = (await response.json()) as GooglePlaySubscriptionResponse;
  return mapGooglePlaySubscription(payload, purchaseToken);
}

export function registerGooglePlaySubscriptionRoutes(app: Express): void {
  app.post(
    "/webhooks/google/play-rtdn",
    async (req: Request, res: ExpressResponse) => {
      try {
        const result = await processGooglePlayNotification(req.body);
        return res.status(200).json(result);
      } catch (error) {
        console.error(
          "[GooglePlaySubscription] Notification processing failed:",
          error,
        );
        return res.status(500).json({
          ok: false,
          error: "Notification processing failed.",
        });
      }
    },
  );
}

export async function processGooglePlayNotification(
  body: unknown,
  deps?: {
    queryFn?: QueryFn;
    validateSubscription?: (
      purchaseToken: string,
    ) => Promise<ValidatedSubscriptionState>;
  },
): Promise<{
  ok: boolean;
  processed: boolean;
  purchaseToken: string | null;
  subscriptionStatus?: SubscriptionStatus;
}> {
  const queryFn = deps?.queryFn ?? query;
  const validateSubscription =
    deps?.validateSubscription ?? validateSubscriptionWithGooglePlay;
  const payload = decodeGooglePlayNotification(body);

  if (payload?.testNotification) {
    return {
      ok: true,
      processed: false,
      purchaseToken: null,
    };
  }

  const purchaseToken = normaliseValue(
    payload?.subscriptionNotification?.purchaseToken,
  );

  if (!purchaseToken) {
    return {
      ok: true,
      processed: false,
      purchaseToken: null,
    };
  }

  const drivers = await queryFn<{ localUserId: string }>(
    `
    SELECT localUserId
    FROM drivers
    WHERE subscriptionId = ?
      AND deletedAt IS NULL
    `,
    [purchaseToken],
  );

  if (drivers.length === 0) {
    return {
      ok: true,
      processed: false,
      purchaseToken,
    };
  }

  const validatedState = await validateSubscription(purchaseToken);

  for (const driver of drivers) {
    await queryFn(
      `
      UPDATE drivers
      SET
        subscriptionStatus = ?,
        subscriptionPlan = ?,
        subscriptionId = ?,
        currentPeriodEnd = ?,
        updatedAt = NOW()
      WHERE localUserId = ?
      LIMIT 1
      `,
      [
        validatedState.subscriptionStatus,
        validatedState.subscriptionPlan,
        validatedState.subscriptionId,
        validatedState.currentPeriodEnd,
        driver.localUserId,
      ],
    );
  }

  return {
    ok: true,
    processed: true,
    purchaseToken,
    subscriptionStatus: validatedState.subscriptionStatus,
  };
}

export function mapGooglePlaySubscription(
  payload: GooglePlaySubscriptionResponse,
  purchaseToken: string,
): ValidatedSubscriptionState {
  const lineItem = pickLatestLineItem(payload.lineItems ?? []);
  const productId = normaliseValue(lineItem?.productId);
  const currentPeriodEnd = toIsoString(lineItem?.expiryTime);
  const subscriptionStatus = mapGooglePlayStatus({
    subscriptionState: payload.subscriptionState ?? null,
    currentPeriodEnd,
  });

  return {
    subscriptionStatus,
    subscriptionPlan: planFromProductId(productId) as SubscriptionPlan | null,
    subscriptionId: purchaseToken,
    currentPeriodEnd,
    productId,
    environment: "GooglePlay",
    rawStatus: null,
  };
}

function mapGooglePlayStatus(params: {
  subscriptionState: string | null;
  currentPeriodEnd: string | null;
}): SubscriptionStatus {
  const expiresAt = params.currentPeriodEnd
    ? new Date(params.currentPeriodEnd).getTime()
    : null;
  const stillInPeriod =
    typeof expiresAt === "number" &&
    Number.isFinite(expiresAt) &&
    expiresAt > Date.now();

  switch (params.subscriptionState) {
    case "SUBSCRIPTION_STATE_ACTIVE":
    case "SUBSCRIPTION_STATE_IN_GRACE_PERIOD":
      return stillInPeriod || !params.currentPeriodEnd ? "active" : "expired";
    case "SUBSCRIPTION_STATE_CANCELED":
      return stillInPeriod ? "active" : "cancelled";
    case "SUBSCRIPTION_STATE_ON_HOLD":
    case "SUBSCRIPTION_STATE_PAUSED":
    case "SUBSCRIPTION_STATE_PENDING":
    case "SUBSCRIPTION_STATE_PENDING_PURCHASE_CANCELED":
      return "cancelled";
    case "SUBSCRIPTION_STATE_EXPIRED":
    default:
      return "expired";
  }
}

function pickLatestLineItem(
  lineItems: NonNullable<GooglePlaySubscriptionResponse["lineItems"]>,
) {
  return [...lineItems].sort((a, b) => {
    const aTime = a.expiryTime ? new Date(a.expiryTime).getTime() : 0;
    const bTime = b.expiryTime ? new Date(b.expiryTime).getTime() : 0;
    return bTime - aTime;
  })[0];
}

function decodeGooglePlayNotification(
  body: unknown,
): GooglePlayNotificationPayload | null {
  if (!body || typeof body !== "object") {
    return null;
  }

  const message = (body as { message?: { data?: unknown } }).message;
  const encoded = typeof message?.data === "string" ? message.data : null;

  if (!encoded) {
    return body as GooglePlayNotificationPayload;
  }

  return JSON.parse(
    Buffer.from(encoded, "base64").toString("utf8"),
  ) as GooglePlayNotificationPayload;
}

async function getGooglePlayAccessToken(): Promise<string> {
  if (cachedAccessToken && cachedAccessToken.expiresAt > Date.now() + 30_000) {
    return cachedAccessToken.token;
  }

  const assertion = createGooglePlayServiceAccountJwt();
  const response = await fetch(GOOGLE_TOKEN_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion,
    }),
  });

  if (!response.ok) {
    const bodyText = await response.text();
    throw new Error(
      `Google Play auth failed with status ${response.status}: ${bodyText}`,
    );
  }

  const payload = (await response.json()) as {
    access_token?: string;
    expires_in?: number;
  };

  if (!payload.access_token) {
    throw new Error("Google Play auth did not return an access token.");
  }

  cachedAccessToken = {
    token: payload.access_token,
    expiresAt: Date.now() + Math.max(payload.expires_in ?? 3600, 60) * 1000,
  };

  return payload.access_token;
}

function createGooglePlayServiceAccountJwt(): string {
  const credentials = getGooglePlayServiceAccount();
  const now = Math.floor(Date.now() / 1000);
  const header = {
    alg: "RS256",
    typ: "JWT",
  };
  const payload = {
    iss: credentials.clientEmail,
    scope: GOOGLE_PLAY_SCOPE,
    aud: GOOGLE_TOKEN_URL,
    iat: now,
    exp: now + 3600,
  };
  const encodedHeader = base64UrlJson(header);
  const encodedPayload = base64UrlJson(payload);
  const unsignedToken = `${encodedHeader}.${encodedPayload}`;
  const signer = crypto.createSign("RSA-SHA256");
  signer.update(unsignedToken);
  signer.end();
  const signature = signer.sign(credentials.privateKey).toString("base64url");
  return `${unsignedToken}.${signature}`;
}

function getGooglePlayServiceAccount(): {
  clientEmail: string;
  privateKey: string;
} {
  const json = process.env.GOOGLE_PLAY_SERVICE_ACCOUNT_JSON?.trim();

  if (json) {
    const parsed = JSON.parse(json) as {
      client_email?: string;
      private_key?: string;
    };
    if (parsed.client_email && parsed.private_key) {
      return {
        clientEmail: parsed.client_email,
        privateKey: normalisePrivateKey(parsed.private_key),
      };
    }
  }

  return {
    clientEmail: requiredEnv("GOOGLE_PLAY_CLIENT_EMAIL"),
    privateKey: normalisePrivateKey(requiredEnv("GOOGLE_PLAY_PRIVATE_KEY")),
  };
}

function getGooglePlayPackageName(): string {
  return (
    process.env.GOOGLE_PLAY_PACKAGE_NAME?.trim() || GOOGLE_PLAY_PACKAGE_NAME
  );
}

function expiredGoogleState(purchaseToken: string): ValidatedSubscriptionState {
  return {
    subscriptionStatus: "expired",
    subscriptionPlan: null,
    subscriptionId: purchaseToken,
    currentPeriodEnd: null,
    productId: null,
    environment: "GooglePlay",
    rawStatus: null,
  };
}

function requiredEnv(name: string): string {
  const value = process.env[name]?.trim();

  if (!value) {
    throw new Error(`${name} is not configured`);
  }

  return value;
}

function normalisePrivateKey(value: string): string {
  return value.includes("\\n") ? value.replace(/\\n/g, "\n") : value;
}

function normaliseValue(value?: string | null): string | null {
  if (typeof value !== "string") {
    return null;
  }

  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function toIsoString(value?: string | null): string | null {
  if (!value) {
    return null;
  }

  const timestamp = new Date(value).getTime();
  return Number.isFinite(timestamp) ? new Date(timestamp).toISOString() : null;
}

function base64UrlJson(value: unknown): string {
  return Buffer.from(JSON.stringify(value)).toString("base64url");
}

function maskValue(value: string): string {
  if (value.length <= 8) {
    return "***";
  }

  return `${value.slice(0, 4)}…${value.slice(-4)}`;
}
