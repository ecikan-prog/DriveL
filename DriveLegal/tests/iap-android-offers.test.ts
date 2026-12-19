import { describe, expect, it } from "vitest";

import {
  getRecurringPricingPhase,
  selectAndroidSubscriptionOffer,
} from "../lib/iap-android-offers";

describe("Android subscription offer selection", () => {
  it("picks the recurring phase price and a free-trial offer token", () => {
    const selected = selectAndroidSubscriptionOffer({
      id: "com.drivelegal.app.monthly",
      displayPrice: "NZ$6.99",
      currency: "NZD",
      subscriptionOffers: [
        {
          id: "trial-offer",
          offerTokenAndroid: "trial-token",
          pricingPhasesAndroid: {
            pricingPhaseList: [
              {
                formattedPrice: "Free",
                priceAmountMicros: "0",
                priceCurrencyCode: "NZD",
                recurrenceMode: 2,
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
        {
          offerTokenAndroid: "base-token",
          pricingPhasesAndroid: {
            pricingPhaseList: [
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
    });

    expect(selected).toEqual(
      expect.objectContaining({
        offerToken: "trial-token",
        displayPrice: "NZ$6.99",
        priceAmountMicros: 6990000,
        hasFreeTrial: true,
      }),
    );
  });

  it("falls back to the base plan offer when no trial is available", () => {
    const selected = selectAndroidSubscriptionOffer({
      productId: "com.drivelegal.app.annual",
      subscriptionOfferDetails: [
        {
          offerToken: "legacy-base-token",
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
    });

    expect(selected?.offerToken).toBe("legacy-base-token");
    expect(selected?.displayPrice).toBe("NZ$69.99");
    expect(selected?.hasFreeTrial).toBe(false);
  });

  it("returns the infinite recurring phase from a mixed offer", () => {
    const phase = getRecurringPricingPhase({
      pricingPhasesAndroid: {
        pricingPhaseList: [
          {
            formattedPrice: "NZ$1.00",
            priceAmountMicros: "1000000",
            recurrenceMode: 2,
          },
          {
            formattedPrice: "NZ$6.99",
            priceAmountMicros: "6990000",
            recurrenceMode: 1,
          },
        ],
      },
    });

    expect(phase?.formattedPrice).toBe("NZ$6.99");
  });
});
