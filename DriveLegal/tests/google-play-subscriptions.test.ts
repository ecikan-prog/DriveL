import { describe, expect, it, vi } from "vitest";

import { syncDriverSubscriptionRecord } from "../server/apple-subscriptions";
import {
  mapGooglePlaySubscription,
  processGooglePlayNotification,
} from "../server/google-play-subscriptions";

describe("Google Play subscription validation", () => {
  it("maps an active Play subscription onto the Drive Legal plan", () => {
    const mapped = mapGooglePlaySubscription(
      {
        subscriptionState: "SUBSCRIPTION_STATE_ACTIVE",
        lineItems: [
          {
            productId: "com.drivelegal.app.monthly",
            expiryTime: "2027-01-09T00:00:00.000Z",
          },
        ],
      },
      "play-token-1",
    );

    expect(mapped).toEqual(
      expect.objectContaining({
        subscriptionStatus: "active",
        subscriptionPlan: "monthly",
        subscriptionId: "play-token-1",
        currentPeriodEnd: "2027-01-09T00:00:00.000Z",
      }),
    );
  });

  it("keeps a cancelled Play subscription active until the paid period ends", () => {
    const mapped = mapGooglePlaySubscription(
      {
        subscriptionState: "SUBSCRIPTION_STATE_CANCELED",
        lineItems: [
          {
            productId: "com.drivelegal.app.annual",
            expiryTime: "2099-01-09T00:00:00.000Z",
          },
        ],
      },
      "play-token-2",
    );

    expect(mapped.subscriptionStatus).toBe("active");
    expect(mapped.subscriptionPlan).toBe("annual");
  });

  it("routes Android sync requests through the Google Play validator", async () => {
    const queryFn = vi.fn(async () => []);
    const validateSubscription = vi.fn(async () => ({
      subscriptionStatus: "active" as const,
      subscriptionPlan: "monthly" as const,
      subscriptionId: "play-token-3",
      currentPeriodEnd: "2027-01-09T00:00:00.000Z",
      productId: "com.drivelegal.app.monthly",
      environment: "GooglePlay",
      rawStatus: null,
    }));

    const result = await syncDriverSubscriptionRecord(
      {
        localUserId: "driver-android",
        requestedStatus: "active",
        requestedPlan: "monthly",
        requestedSubscriptionId: "play-token-3",
        requestedStore: "google",
      },
      {
        queryFn: queryFn as any,
        validateSubscription,
      },
    );

    expect(validateSubscription).toHaveBeenCalledWith("play-token-3");
    expect(result).toEqual({
      success: true,
      subscriptionStatus: "active",
      subscriptionPlan: "monthly",
      subscriptionId: "play-token-3",
      currentPeriodEnd: "2027-01-09T00:00:00.000Z",
    });
  });

  it("updates stored status from a Play real-time developer notification", async () => {
    const queryFn = vi
      .fn()
      .mockResolvedValueOnce([{ localUserId: "driver-android" }])
      .mockResolvedValueOnce([]);

    const result = await processGooglePlayNotification(
      {
        message: {
          data: Buffer.from(
            JSON.stringify({
              packageName: "com.drivelegal.app",
              subscriptionNotification: {
                notificationType: 2,
                purchaseToken: "play-token-4",
                subscriptionId: "com.drivelegal.app.monthly",
              },
            }),
          ).toString("base64"),
        },
      },
      {
        queryFn: queryFn as any,
        validateSubscription: async () => ({
          subscriptionStatus: "expired",
          subscriptionPlan: "monthly",
          subscriptionId: "play-token-4",
          currentPeriodEnd: "2026-12-01T00:00:00.000Z",
          productId: "com.drivelegal.app.monthly",
          environment: "GooglePlay",
          rawStatus: null,
        }),
      },
    );

    expect(result).toEqual({
      ok: true,
      processed: true,
      purchaseToken: "play-token-4",
      subscriptionStatus: "expired",
    });
    expect(queryFn).toHaveBeenCalledTimes(2);
  });
});
