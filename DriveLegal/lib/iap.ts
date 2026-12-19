/**
 * In-app purchase integration for Drive Legal.
 *
 * Uses react-native-iap as the direct StoreKit / Google Play Billing wrapper.
 *
 * How entitlement checking works
 * ────────────────────────────────
 * `IAP.getAvailablePurchases()` returns only purchases that are currently
 * active and non-expired. Historical lapsed purchases are NOT included.
 *
 * This means:
 *   - Active subscription         → present in getAvailablePurchases()
 *   - Expired subscription        → absent
 *   - Cancelled (within period)   → present until billing period ends
 *   - Cancelled (period ended)    → absent
 *   - No purchase                 → absent
 *   - Network/store error         → throws; callers fail-safe (no access granted)
 *
 * App Store Connect setup required
 * ─────────────────────────────────
 * 1. Paid Apps Agreement must be active (Agreements, Tax, and Banking).
 * 2. Create a Subscription Group (e.g. "Drive Legal Premium").
 * 3. Create two Auto-Renewable Subscriptions inside that group:
 *      Product ID:  com.drivelegal.app.monthly
 *      Display name: Drive Legal Monthly
 *      Price: NZD $6.99/month
 *
 *      Product ID:  com.drivelegal.app.annual
 *      Display name: Drive Legal Annual
 *      Price: NZD $69.99/year
 * 4. On each product (or on the group) configure a free-trial introductory
 *    offer: 21 days free, then full price.
 *
 * Google Play Console setup required
 * ──────────────────────────────────
 * 1. Create subscriptions with the same product IDs:
 *      com.drivelegal.app.monthly
 *      com.drivelegal.app.annual
 * 2. Add an auto-renewing base plan to each subscription and activate it.
 * 3. Optionally add a 21-day free-trial offer on each base plan.
 * 4. The Android app must be uploaded to a Play track and licensed testers
 *    added before prices and purchases work on device.
 */

import * as IAP from "react-native-iap";
import { Platform } from "react-native";
import {
  selectAndroidSubscriptionOffer,
  type AndroidSubscriptionProductLike,
} from "./iap-android-offers";
import {
  planFromProductId,
  SUBSCRIPTION_PRODUCT_IDS,
  type SubscriptionPlan,
} from "./subscription-products";

// ─── Product IDs ──────────────────────────────────────────────────────────────
// These must be identical to the Product IDs in App Store Connect and Play Console.
export const IAP_PRODUCT_IDS = SUBSCRIPTION_PRODUCT_IDS;

export type IAPPlan = SubscriptionPlan;

export type IAPProduct = {
  productId: string;
  title: string;
  description: string;
  price: string; // Store-localised display string e.g. "NZ$6.99"
  displayPrice: string;
  priceAmountMicros: number;
  priceCurrencyCode: string;
  offerToken?: string | null;
};

export type PurchaseResult =
  | {
      success: true;
      plan: IAPPlan;
      transactionId: string;
      originalTransactionId: string | null;
      purchaseTime: number;
      appAccountToken: string | null;
      store?: "apple" | "google" | null;
    }
  | { success: false; cancelled: boolean; error: string };

export type EntitlementResult = {
  isActive: boolean;
  plan: IAPPlan | null;
  /** Verified expiry date — set when the store provides it, null otherwise */
  expiryDate: Date | null;
  /** Store transaction / order identifier for the active purchase */
  transactionId: string | null;
  originalTransactionId: string | null;
  appAccountToken: string | null;
  store?: "apple" | "google" | null;
};

type ActivePurchaseAttempt = {
  id: symbol;
  sku: string;
  requestedAppAccountToken?: string | null;
};

type StorePurchase = IAP.Purchase & {
  appAccountToken?: string | null;
  originalTransactionIdentifierIOS?: string | null;
  obfuscatedAccountIdAndroid?: string | null;
  isAcknowledgedAndroid?: boolean | null;
  isSuspendedAndroid?: boolean | null;
  purchaseToken?: string | null;
};

// ─── Connection ───────────────────────────────────────────────────────────────

let connected = false;
let activePurchaseAttempt: ActivePurchaseAttempt | null = null;
const androidOfferTokens = new Map<string, string>();

/**
 * Open the StoreKit / Play Billing connection.
 * Safe to call multiple times — subsequent calls are no-ops.
 */
async function ensureConnected(): Promise<void> {
  if (!isNativeStore() || connected) return;
  await IAP.initConnection();
  connected = true;
}

/**
 * Close the store connection.  Call on app unmount if desired.
 * Internal use only — not exported because callers use the higher-level functions.
 */
export async function teardownIAP(): Promise<void> {
  if (!isNativeStore() || !connected) return;
  try {
    await IAP.endConnection();
  } catch {
    // best-effort
  }
  connected = false;
}

// ─── Product Loading ──────────────────────────────────────────────────────────

/**
 * Fetch localised subscription product metadata from the App Store or Google Play.
 * Returns an empty array on unsupported platforms or if the products are not
 * yet configured in the store.
 */
export async function loadIAPProducts(): Promise<IAPProduct[]> {
  if (!isNativeStore()) return [];

  try {
    await ensureConnected();

    const skus = Object.values(IAP_PRODUCT_IDS);
    const products = ((await IAP.fetchProducts({
      skus,
      type: "subs",
    })) ?? []) as Array<Record<string, any>>;

    for (const sku of skus) {
      const product = products.find((p) => getProductId(p) === sku);

      if (!product) {
        console.warn("[IAP] Store product missing:", { productId: sku });
        continue;
      }

      console.log("[IAP] Store product loaded:", {
        productId: getProductId(product),
        displayPrice: product.displayPrice ?? product.localizedPrice ?? null,
        localizedPrice: product.localizedPrice ?? null,
        price: product.price ?? null,
        priceLocaleCurrencyCode:
          product.priceLocale?.currencyCode ?? product.currency ?? null,
        title: product.title ?? null,
      });
    }

    return products
      .filter((p) => skus.includes(getProductId(p) as any))
      .map((p) => mapStoreProduct(p))
      .filter((p): p is IAPProduct => Boolean(p));
  } catch (err) {
    console.warn("[IAP] loadIAPProducts failed:", err);
    return [];
  }
}

// ─── Purchase ─────────────────────────────────────────────────────────────────

/**
 * Initiate a subscription purchase for the given plan.
 * Displays the native App Store or Google Play payment sheet.
 *
 * react-native-iap uses a purchase-listener pattern.  We attach a
 * one-shot listener before calling requestPurchase(), resolve when a
 * result arrives, and remove the listener afterward.
 */
export async function purchasePlan(
  plan: IAPPlan,
  appAccountToken?: string | null,
): Promise<PurchaseResult> {
  if (!isNativeStore()) {
    return {
      success: false,
      cancelled: false,
      error: "In-app purchases are only available on iOS and Android.",
    };
  }

  await ensureConnected();

  const sku = IAP_PRODUCT_IDS[plan];
  const purchaseAttempt: ActivePurchaseAttempt = {
    id: Symbol(`purchase:${sku}`),
    sku,
    requestedAppAccountToken: appAccountToken,
  };

  if (activePurchaseAttempt) {
    return {
      success: false,
      cancelled: false,
      error: "Another subscription purchase is already in progress.",
    };
  }

  if (isAndroid()) {
    const offerToken = await resolveAndroidOfferToken(sku);
    if (!offerToken) {
      return {
        success: false,
        cancelled: false,
        error:
          "Google Play did not return a subscription offer for this plan. Please try again in a moment.",
      };
    }
  }

  activePurchaseAttempt = purchaseAttempt;

  return new Promise<PurchaseResult>((resolve) => {
    let settled = false;

    function settle(result: PurchaseResult) {
      if (settled) return;
      settled = true;
      if (activePurchaseAttempt?.id === purchaseAttempt.id) {
        activePurchaseAttempt = null;
      }
      purchaseUpdateSubscription?.remove?.();
      purchaseErrorSubscription?.remove?.();
      resolve(result);
    }

    // Listen for a successful purchase
    const purchaseUpdateSubscription = IAP.purchaseUpdatedListener(
      async (purchase: IAP.Purchase) => {
        if (purchase.productId !== sku) return;
        if (activePurchaseAttempt?.id !== purchaseAttempt.id) return;

        const storePurchase = purchase as StorePurchase;

        if (storePurchase.purchaseState === "pending") {
          settle({
            success: false,
            cancelled: false,
            error:
              "Your purchase is pending approval. Drive Legal will unlock once the store confirms payment.",
          });
          return;
        }

        try {
          // Acknowledge/finish the transaction so the store clears the queue
          await IAP.finishTransaction({ purchase, isConsumable: false });
        } catch {
          // If finish fails the transaction will be retried on next launch
        }

        settle(buildSuccessfulPurchaseResult(plan, storePurchase, purchaseAttempt));
      },
    );

    // Listen for purchase errors
    const purchaseErrorSubscription = IAP.purchaseErrorListener(
      (error: IAP.PurchaseError) => {
        if ((error as any).productId && (error as any).productId !== sku)
          return;

        if (isUserCancelled(error)) {
          settle({
            success: false,
            cancelled: true,
            error: "Purchase cancelled.",
          });
          return;
        }

        settle({
          success: false,
          cancelled: false,
          error: error.message ?? "Purchase failed. Please try again.",
        });
      },
    );

    requestStoreSubscription(sku, purchaseAttempt.requestedAppAccountToken).catch(
      (err: any) => {
        if (isUserCancelled(err)) {
          settle({
            success: false,
            cancelled: true,
            error: "Purchase cancelled.",
          });
        } else {
          settle({
            success: false,
            cancelled: false,
            error: err?.message ?? "Unable to initiate purchase.",
          });
        }
      },
    );
  });
}

// ─── Live Entitlement Check ───────────────────────────────────────────────────

/**
 * Query the store for the user's CURRENT active subscription entitlement.
 *
 * `getAvailablePurchases()` returns only active, non-expired purchases.
 * Expired, cancelled-and-lapsed, and never-purchased states all return an
 * empty list.  This is the correct production entitlement check.
 *
 * On network/store error this throws — callers must handle errors safely
 * and must NOT grant premium access merely because an error occurred.
 */
export async function checkCurrentEntitlement(): Promise<EntitlementResult> {
  if (!isNativeStore()) {
    return emptyEntitlement();
  }

  await ensureConnected();

  await IAP.fetchProducts({
    skus: Object.values(IAP_PRODUCT_IDS),
    type: "subs",
  });

  const purchases = (await IAP.getAvailablePurchases()) as StorePurchase[];

  const knownSkus = Object.values(IAP_PRODUCT_IDS) as string[];

  // Find the most recent purchase for one of our subscription product IDs
  const active = purchases
    .filter((p) => knownSkus.includes(p.productId))
    .filter((p) => p.purchaseState !== "pending")
    .filter((p) => p.isSuspendedAndroid !== true)
    .sort((a, b) => {
      const ta = a.transactionDate ? new Date(a.transactionDate).getTime() : 0;
      const tb = b.transactionDate ? new Date(b.transactionDate).getTime() : 0;
      return tb - ta;
    });

  if (active.length === 0) {
    return emptyEntitlement();
  }

  const latest = active[0];

  if (isAndroid() && latest.isAcknowledgedAndroid === false) {
    try {
      await IAP.finishTransaction({ purchase: latest, isConsumable: false });
    } catch {
      // Acknowledgement will be retried on the next entitlement check.
    }
  }

  const plan = planFromProductId(latest.productId);

  // Auto-renewable subscription receipts do not always embed a plain expiry
  // field in the JS object. Presence in getAvailablePurchases() is itself the
  // proof of an active subscription. We estimate the period end for display.
  const purchaseTime = latest.transactionDate
    ? new Date(latest.transactionDate).getTime()
    : Date.now();
  const expiryDate = plan ? estimatePeriodEnd(plan, purchaseTime) : null;
  const identifiers = getPurchaseIdentifiers(latest);

  return {
    isActive: true,
    plan,
    expiryDate,
    transactionId: identifiers.transactionId,
    originalTransactionId: identifiers.originalTransactionId,
    appAccountToken: getPurchaseAccountToken(latest),
    store: isAndroid() ? "google" : "apple",
  };
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function isIOS(): boolean {
  return Platform.OS === "ios";
}

function isAndroid(): boolean {
  return Platform.OS === "android";
}

function isNativeStore(): boolean {
  return isIOS() || isAndroid();
}

function emptyEntitlement(): EntitlementResult {
  return {
    isActive: false,
    plan: null,
    expiryDate: null,
    transactionId: null,
    originalTransactionId: null,
    appAccountToken: null,
    store: null,
  };
}

function getProductId(product: Record<string, any> | null | undefined): string {
  return String(product?.productId ?? product?.id ?? "");
}

function mapStoreProduct(product: Record<string, any>): IAPProduct | null {
  const productId = getProductId(product);
  if (!productId) {
    return null;
  }

  if (isAndroid()) {
    const selectedOffer = selectAndroidSubscriptionOffer(
      product as AndroidSubscriptionProductLike,
    );

    if (!selectedOffer) {
      console.warn("[IAP] Google Play subscription offer missing:", {
        productId,
      });
      return null;
    }

    androidOfferTokens.set(productId, selectedOffer.offerToken);

    return {
      productId,
      title: product.title ?? product.nameAndroid ?? productId,
      description: product.description ?? "",
      price: selectedOffer.displayPrice,
      displayPrice: selectedOffer.displayPrice,
      priceAmountMicros: selectedOffer.priceAmountMicros,
      priceCurrencyCode: selectedOffer.priceCurrencyCode,
      offerToken: selectedOffer.offerToken,
    };
  }

  const displayPrice =
    product.displayPrice ?? product.localizedPrice ?? product.price ?? "";
  const priceNum =
    typeof product.price === "number"
      ? product.price
      : parseFloat(product.price ?? "0");
  const currency =
    product.priceLocale?.currencyCode ?? product.currency ?? "NZD";

  return {
    productId,
    title: product.title,
    description: product.description,
    price: String(displayPrice),
    displayPrice: String(displayPrice),
    priceAmountMicros: Math.round((Number.isFinite(priceNum) ? priceNum : 0) * 1_000_000),
    priceCurrencyCode: currency,
  };
}

async function resolveAndroidOfferToken(sku: string): Promise<string | null> {
  const cached = androidOfferTokens.get(sku);
  if (cached) {
    return cached;
  }

  const products = await loadIAPProducts();
  return products.find((product) => product.productId === sku)?.offerToken ?? null;
}

async function requestStoreSubscription(
  sku: string,
  appAccountToken?: string | null,
): Promise<void> {
  if (isAndroid()) {
    const offerToken = await resolveAndroidOfferToken(sku);
    if (!offerToken) {
      throw new Error(
        "Google Play did not return a subscription offer for this plan.",
      );
    }

    await IAP.requestPurchase({
      type: "subs",
      request: {
        google: {
          skus: [sku],
          subscriptionOffers: [{ sku, offerToken }],
          obfuscatedAccountId: appAccountToken ?? undefined,
        },
      },
    });
    return;
  }

  await IAP.requestPurchase({
    type: "subs",
    request: {
      apple: {
        sku,
        appAccountToken: appAccountToken ?? undefined,
      },
    },
  });
}

function buildSuccessfulPurchaseResult(
  plan: IAPPlan,
  purchase: StorePurchase,
  purchaseAttempt: ActivePurchaseAttempt,
): PurchaseResult {
  const identifiers = getPurchaseIdentifiers(purchase);

  return {
    success: true,
    plan,
    transactionId: identifiers.transactionId,
    originalTransactionId: identifiers.originalTransactionId,
    purchaseTime: purchase.transactionDate
      ? new Date(purchase.transactionDate).getTime()
      : Date.now(),
    appAccountToken: resolvePurchaseAppAccountToken(
      getPurchaseAccountToken(purchase),
      purchaseAttempt.requestedAppAccountToken,
    ),
    store: isAndroid() ? "google" : "apple",
  };
}

function getPurchaseIdentifiers(purchase: StorePurchase): {
  transactionId: string;
  originalTransactionId: string | null;
} {
  if (isAndroid()) {
    const purchaseToken =
      purchase.purchaseToken ??
      (typeof purchase.id === "string" ? purchase.id : null);
    return {
      transactionId: purchase.transactionId ?? purchaseToken ?? purchase.productId,
      originalTransactionId: purchaseToken,
    };
  }

  return {
    transactionId: purchase.transactionId ?? purchase.id ?? purchase.productId,
    originalTransactionId: purchase.originalTransactionIdentifierIOS ?? null,
  };
}

function getPurchaseAccountToken(purchase: StorePurchase): string | null {
  if (isAndroid()) {
    return purchase.obfuscatedAccountIdAndroid ?? null;
  }

  return purchase.appAccountToken ?? null;
}

function isUserCancelled(error: { code?: string } | null | undefined): boolean {
  return error?.code === "user-cancelled" || error?.code === "E_USER_CANCELLED";
}

function resolvePurchaseAppAccountToken(
  returnedAppAccountToken: unknown,
  requestedAppAccountToken?: string | null,
): string | null {
  if (
    typeof returnedAppAccountToken === "string" &&
    returnedAppAccountToken.length > 0
  ) {
    return returnedAppAccountToken;
  }

  if (
    requestedAppAccountToken === null ||
    typeof requestedAppAccountToken === "undefined"
  ) {
    return null;
  }

  return requestedAppAccountToken;
}

export { planFromProductId };

/** Compute an approximate period-end date from a purchase time for UI display. */
export function estimatePeriodEnd(plan: IAPPlan, purchaseTime: number): Date {
  const d = new Date(purchaseTime);
  if (plan === "annual") {
    d.setFullYear(d.getFullYear() + 1);
  } else {
    d.setMonth(d.getMonth() + 1);
  }
  return d;
}
