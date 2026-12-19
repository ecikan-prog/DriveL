import { beforeEach, describe, expect, it, vi } from "vitest";

const mockIapState = vi.hoisted(() => {
  return {
    purchaseUpdatedHandler: null as
      | ((
          purchase: Record<string, any>,
        ) => Promise<void> | void)
      | null,
    purchaseErrorHandler: null as ((error: any) => void) | null,
    nextPurchase: null as Record<string, any> | null,
    requestPurchaseImpl: null as (() => Promise<unknown>) | null,
    platform: "ios" as "ios" | "android",
    products: [] as Record<string, any>[],
    availablePurchases: [] as Record<string, any>[],
  };
});

vi.mock("react-native", () => ({
  Platform: {
    get OS() {
      return mockIapState.platform;
    },
  },
}));

vi.mock("react-native-iap", () => {
  return {
    initConnection: vi.fn(async () => true),
    endConnection: vi.fn(async () => true),
    fetchProducts: vi.fn(async () => mockIapState.products),
    getAvailablePurchases: vi.fn(async () => mockIapState.availablePurchases),
    finishTransaction: vi.fn(async () => true),
    purchaseUpdatedListener: vi.fn((handler: any) => {
      mockIapState.purchaseUpdatedHandler = handler;
      return { remove: vi.fn() };
    }),
    purchaseErrorListener: vi.fn((handler: any) => {
      mockIapState.purchaseErrorHandler = handler;
      return { remove: vi.fn() };
    }),
    requestPurchase: vi.fn(async () => {
      if (mockIapState.requestPurchaseImpl) {
        return mockIapState.requestPurchaseImpl();
      }
      if (mockIapState.nextPurchase && mockIapState.purchaseUpdatedHandler) {
        await mockIapState.purchaseUpdatedHandler(mockIapState.nextPurchase);
      }
      return null;
    }),
  };
});

import * as IAP from "react-native-iap";
import {
  checkCurrentEntitlement,
  loadIAPProducts,
  purchasePlan,
} from "../lib/iap";

describe("purchasePlan appAccountToken propagation", () => {
  beforeEach(() => {
    mockIapState.purchaseUpdatedHandler = null;
    mockIapState.purchaseErrorHandler = null;
    mockIapState.nextPurchase = null;
    mockIapState.requestPurchaseImpl = null;
    mockIapState.platform = "ios";
    mockIapState.products = [];
    mockIapState.availablePurchases = [];
    vi.clearAllMocks();
  });

  it("uses Apple-returned token when it is non-empty", async () => {
    mockIapState.nextPurchase = {
      productId: "com.drivelegal.app.monthly",
      transactionId: "tx-1",
      transactionDate: Date.now(),
      appAccountToken: "apple-token",
    };

    const result = await purchasePlan("monthly", "requested-token");

    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.appAccountToken).toBe("apple-token");
      expect(result.store).toBe("apple");
    }
  });

  it("falls back to requested token when Apple token is null", async () => {
    mockIapState.nextPurchase = {
      productId: "com.drivelegal.app.monthly",
      transactionId: "tx-2",
      transactionDate: Date.now(),
      appAccountToken: null,
    };

    const result = await purchasePlan("monthly", "requested-token");

    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.appAccountToken).toBe("requested-token");
    }
  });

  it("falls back to requested token when Apple token is empty", async () => {
    mockIapState.nextPurchase = {
      productId: "com.drivelegal.app.monthly",
      transactionId: "tx-3",
      transactionDate: Date.now(),
      appAccountToken: "",
    };

    const result = await purchasePlan("monthly", "requested-token");

    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.appAccountToken).toBe("requested-token");
    }
  });

  it("does not invent a token when no requested token is provided", async () => {
    mockIapState.nextPurchase = {
      productId: "com.drivelegal.app.monthly",
      transactionId: "tx-4",
      transactionDate: Date.now(),
      appAccountToken: undefined,
    };

    const result = await purchasePlan("monthly", undefined as any);

    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.appAccountToken).toBeNull();
    }
    expect(IAP.requestPurchase).toHaveBeenCalledWith({
      type: "subs",
      request: {
        apple: {
          sku: "com.drivelegal.app.monthly",
          appAccountToken: undefined,
        },
      },
    });
  });

  it("does not leak one account token into another purchase attempt", async () => {
    let releaseFirstRequest: (() => void) | null = null;

    mockIapState.requestPurchaseImpl = () =>
      new Promise((resolve) => {
        releaseFirstRequest = () => resolve(null);
      });

    const firstPurchase = purchasePlan("monthly", "account-a-token");
    await Promise.resolve();

    const secondPurchase = await purchasePlan("monthly", "account-b-token");

    expect(secondPurchase).toEqual({
      success: false,
      cancelled: false,
      error: "Another subscription purchase is already in progress.",
    });

    mockIapState.requestPurchaseImpl = null;
    await mockIapState.purchaseUpdatedHandler?.({
      productId: "com.drivelegal.app.monthly",
      transactionId: "tx-5",
      transactionDate: Date.now(),
      appAccountToken: null,
    });
    releaseFirstRequest?.();

    const firstResult = await firstPurchase;
    expect(firstResult.success).toBe(true);
    if (firstResult.success) {
      expect(firstResult.appAccountToken).toBe("account-a-token");
    }
    expect(IAP.requestPurchase).toHaveBeenCalledTimes(1);
  });
});

describe("Android Google Play Billing", () => {
  beforeEach(() => {
    mockIapState.purchaseUpdatedHandler = null;
    mockIapState.purchaseErrorHandler = null;
    mockIapState.nextPurchase = null;
    mockIapState.requestPurchaseImpl = null;
    mockIapState.platform = "android";
    mockIapState.availablePurchases = [];
    mockIapState.products = [
      {
        id: "com.drivelegal.app.monthly",
        title: "Drive Legal Monthly",
        description: "Monthly plan",
        displayPrice: "NZ$6.99",
        currency: "NZD",
        price: 6.99,
        subscriptionOffers: [
          {
            id: "trial",
            offerTokenAndroid: "monthly-trial-token",
            paymentMode: "free-trial",
            displayPrice: "Free",
            pricingPhasesAndroid: {
              pricingPhaseList: [
                {
                  formattedPrice: "Free",
                  priceAmountMicros: "0",
                  priceCurrencyCode: "NZD",
                  recurrenceMode: 3,
                },
                {
                  formattedPrice: "NZ$6.99",
                  priceAmountMicros: "6990000",
                  priceCurrencyCode: "NZD",
                  recurrenceMode: 1,
                },
              ],
            },
          },
        ],
      },
      {
        id: "com.drivelegal.app.annual",
        title: "Drive Legal Annual",
        description: "Annual plan",
        displayPrice: "NZ$69.99",
        currency: "NZD",
        price: 69.99,
        subscriptionOffers: [
          {
            offerTokenAndroid: "annual-base-token",
            displayPrice: "NZ$69.99",
            pricingPhasesAndroid: {
              pricingPhaseList: [
                {
                  formattedPrice: "NZ$69.99",
                  priceAmountMicros: "69990000",
                  priceCurrencyCode: "NZD",
                  recurrenceMode: 1,
                },
              ],
            },
          },
        ],
      },
    ];
    vi.clearAllMocks();
  });

  it("loads localised Google Play prices from the recurring offer phase", async () => {
    const products = await loadIAPProducts();

    expect(products).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          productId: "com.drivelegal.app.monthly",
          displayPrice: "NZ$6.99",
          offerToken: "monthly-trial-token",
        }),
        expect.objectContaining({
          productId: "com.drivelegal.app.annual",
          displayPrice: "NZ$69.99",
          offerToken: "annual-base-token",
        }),
      ]),
    );
  });

  it("purchases with the selected Google Play offer token", async () => {
    mockIapState.nextPurchase = {
      productId: "com.drivelegal.app.monthly",
      transactionId: "GPA.1234",
      purchaseToken: "play-purchase-token",
      transactionDate: Date.now(),
      obfuscatedAccountIdAndroid: "requested-token",
    };

    const result = await purchasePlan("monthly", "requested-token");

    expect(IAP.requestPurchase).toHaveBeenCalledWith({
      type: "subs",
      request: {
        google: {
          skus: ["com.drivelegal.app.monthly"],
          subscriptionOffers: [
            {
              sku: "com.drivelegal.app.monthly",
              offerToken: "monthly-trial-token",
            },
          ],
          obfuscatedAccountId: "requested-token",
        },
      },
    });
    expect(IAP.finishTransaction).toHaveBeenCalledWith({
      purchase: mockIapState.nextPurchase,
      isConsumable: false,
    });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.originalTransactionId).toBe("play-purchase-token");
      expect(result.store).toBe("google");
    }
  });

  it("restores an active Google Play subscription from available purchases", async () => {
    mockIapState.availablePurchases = [
      {
        productId: "com.drivelegal.app.annual",
        transactionId: "GPA.9999",
        purchaseToken: "restored-play-token",
        transactionDate: Date.now(),
        isAcknowledgedAndroid: true,
      },
    ];

    const entitlement = await checkCurrentEntitlement();

    expect(entitlement).toEqual(
      expect.objectContaining({
        isActive: true,
        plan: "annual",
        originalTransactionId: "restored-play-token",
        store: "google",
      }),
    );
  });
});
