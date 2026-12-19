import { Platform } from "react-native";

export function isNativeStorePlatform(): boolean {
  return Platform.OS === "ios" || Platform.OS === "android";
}

export function getStoreDisplayName(): string {
  return Platform.OS === "android" ? "Google Play" : "App Store";
}

export function getStoreAccountName(): string {
  return Platform.OS === "android" ? "Google Play account" : "Apple ID";
}

export function getManageSubscriptionUrl(): string {
  if (Platform.OS === "android") {
    return "https://play.google.com/store/account/subscriptions?package=com.drivelegal.app";
  }

  return "https://apps.apple.com/account/subscriptions";
}

export function getPricingUnavailableMessage(): string {
  if (Platform.OS === "android") {
    return "Google Play pricing is temporarily unavailable. Please wait for the prices to load before subscribing.";
  }

  return "App Store pricing is temporarily unavailable. Please wait for the prices to load before subscribing.";
}

export function getPaymentLegalCopy(): string {
  if (Platform.OS === "android") {
    return "Payment will be charged to your Google Play account at confirmation of purchase. Subscription automatically renews unless cancelled at least 24 hours before the end of the current period. Manage or cancel your subscription in your Google Play account settings.";
  }

  return "Payment will be charged to your Apple ID account at confirmation of purchase. Subscription automatically renews unless cancelled at least 24 hours before the end of the current period. Manage or cancel your subscription in your Apple ID account settings.";
}
