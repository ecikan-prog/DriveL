/**
 * Google Play subscription offer helpers for react-native-iap.
 *
 * Play Billing returns one or more offers per subscription SKU. Each offer
 * includes an offerToken required to start a purchase, plus pricing phases
 * (free trial / intro / recurring). Drive Legal displays the recurring phase
 * price and prefers an eligible free-trial offer when Play returns one.
 */

export type AndroidPricingPhase = {
  billingCycleCount?: number | null;
  billingPeriod?: string | null;
  formattedPrice?: string | null;
  priceAmountMicros?: string | number | null;
  priceCurrencyCode?: string | null;
  recurrenceMode?: number | null;
};

export type AndroidSubscriptionOffer = {
  basePlanIdAndroid?: string | null;
  currency?: string | null;
  displayPrice?: string | null;
  id?: string | null;
  offerToken?: string | null;
  offerTokenAndroid?: string | null;
  paymentMode?: string | null;
  price?: number | null;
  pricingPhasesAndroid?: {
    pricingPhaseList?: AndroidPricingPhase[] | null;
  } | null;
  type?: string | null;
};

export type AndroidSubscriptionProductLike = {
  id?: string | null;
  productId?: string | null;
  title?: string | null;
  description?: string | null;
  displayPrice?: string | null;
  currency?: string | null;
  price?: number | string | null;
  subscriptionOffers?: AndroidSubscriptionOffer[] | null;
  subscriptionOfferDetails?: AndroidSubscriptionOffer[] | null;
  subscriptionOfferDetailsAndroid?: AndroidSubscriptionOffer[] | null;
};

export type SelectedAndroidOffer = {
  offer: AndroidSubscriptionOffer;
  offerToken: string;
  displayPrice: string;
  priceAmountMicros: number;
  priceCurrencyCode: string;
  hasFreeTrial: boolean;
};

const RECURRENCE_MODE_INFINITE = 1;

export function getAndroidProductId(
  product: AndroidSubscriptionProductLike | null | undefined,
): string | null {
  const productId = product?.productId ?? product?.id ?? null;
  return typeof productId === "string" && productId.trim().length > 0
    ? productId
    : null;
}

export function getAndroidSubscriptionOffers(
  product: AndroidSubscriptionProductLike | null | undefined,
): AndroidSubscriptionOffer[] {
  const offers =
    product?.subscriptionOffers ??
    product?.subscriptionOfferDetailsAndroid ??
    product?.subscriptionOfferDetails ??
    [];

  return Array.isArray(offers) ? offers.filter(Boolean) : [];
}

export function getOfferToken(
  offer: AndroidSubscriptionOffer | null | undefined,
): string | null {
  const token = offer?.offerTokenAndroid ?? offer?.offerToken ?? null;
  return typeof token === "string" && token.trim().length > 0 ? token : null;
}

export function getPricingPhases(
  offer: AndroidSubscriptionOffer | null | undefined,
): AndroidPricingPhase[] {
  const phases = offer?.pricingPhasesAndroid?.pricingPhaseList;
  return Array.isArray(phases) ? phases.filter(Boolean) : [];
}

export function isFreeTrialPhase(phase: AndroidPricingPhase): boolean {
  const micros = parseMicros(phase.priceAmountMicros);
  return micros === 0;
}

export function offerHasFreeTrial(offer: AndroidSubscriptionOffer): boolean {
  if (offer.paymentMode === "free-trial") {
    return true;
  }

  return getPricingPhases(offer).some(isFreeTrialPhase);
}

export function getRecurringPricingPhase(
  offer: AndroidSubscriptionOffer,
): AndroidPricingPhase | null {
  const phases = getPricingPhases(offer);

  if (phases.length === 0) {
    return null;
  }

  const infinitePhase = [...phases]
    .reverse()
    .find((phase) => phase.recurrenceMode === RECURRENCE_MODE_INFINITE);

  if (infinitePhase) {
    return infinitePhase;
  }

  const paidPhase = [...phases]
    .reverse()
    .find((phase) => parseMicros(phase.priceAmountMicros) > 0);

  return paidPhase ?? phases[phases.length - 1] ?? null;
}

export function selectAndroidSubscriptionOffer(
  product: AndroidSubscriptionProductLike | null | undefined,
): SelectedAndroidOffer | null {
  const offers = getAndroidSubscriptionOffers(product)
    .map((offer) => {
      const offerToken = getOfferToken(offer);
      return offerToken ? { offer, offerToken } : null;
    })
    .filter(
      (
        candidate,
      ): candidate is { offer: AndroidSubscriptionOffer; offerToken: string } =>
        Boolean(candidate),
    );

  if (offers.length === 0) {
    return null;
  }

  const trialOffer = offers.find(({ offer }) => offerHasFreeTrial(offer));
  const basePlanOffer = offers.find(({ offer }) => !offer.id);
  const selected = trialOffer ?? basePlanOffer ?? offers[0];
  const recurringPhase = getRecurringPricingPhase(selected.offer);
  const displayPrice =
    recurringPhase?.formattedPrice ||
    selected.offer.displayPrice ||
    product?.displayPrice ||
    "";
  const priceAmountMicros =
    parseMicros(recurringPhase?.priceAmountMicros) ||
    (typeof selected.offer.price === "number"
      ? Math.round(selected.offer.price * 1_000_000)
      : 0) ||
    (typeof product?.price === "number"
      ? Math.round(product.price * 1_000_000)
      : 0);
  const priceCurrencyCode =
    recurringPhase?.priceCurrencyCode ||
    selected.offer.currency ||
    product?.currency ||
    "NZD";

  return {
    offer: selected.offer,
    offerToken: selected.offerToken,
    displayPrice,
    priceAmountMicros,
    priceCurrencyCode,
    hasFreeTrial: offerHasFreeTrial(selected.offer),
  };
}

function parseMicros(value: string | number | null | undefined): number {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }

  if (typeof value === "string" && value.trim().length > 0) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : 0;
  }

  return 0;
}
