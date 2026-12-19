/**
 * Paywall Screen — shown when the 21-day trial expires or when the user
 * navigates to subscription management.
 *
 * Purchase flow (iOS and Android production):
 *   1. Load product metadata from the App Store or Google Play.
 *   2. User selects Monthly or Annual plan.
 *   3. "Subscribe Now" calls purchasePlan() which triggers the native
 *      StoreKit or Google Play Billing sheet (react-native-iap).
 *   4. The resulting store transaction must match the authenticated
 *      Drive Legal account before the server and local cache are updated.
 *   5. Paywall closes only after account sync succeeds.
 *
 * There is NO Stripe integration, NO "Simulate Subscribe" dialog, and NO
 * demo/fake activation path in this file.
 */
import React, { useEffect, useMemo, useState } from "react";
import {
  View,
  Text,
  TouchableOpacity,
  ScrollView,
  Alert,
  Image,
  Platform,
  ActivityIndicator,
  Linking,
} from "react-native";
import { useRouter } from "expo-router";
import { showManageSubscriptionsIOS } from "react-native-iap";
import { ScreenContainer } from "@/components/screen-container";
import { useAuthContext } from "@/lib/auth-context";
import { getAuthSession } from "@/lib/app-session";
import {
  restoreDriverSessionCloud,
  syncSubscriptionToCloud,
} from "@/lib/cloud-sync";
import {
  getSubscriptionState,
  getTrialDaysLeft,
  syncSubscriptionFromServer,
} from "@/lib/subscription";
import {
  getActiveSubscriptionSummary,
  hasMatchingActiveEntitlement,
  hasPriorSubscriptionEvidence,
  shouldShowSubscriptionCheckingState,
} from "@/lib/subscription-display";
import {
  loadIAPProducts,
  purchasePlan,
  checkCurrentEntitlement,
  IAP_PRODUCT_IDS,
  type IAPProduct,
  type IAPPlan,
} from "@/lib/iap";
import {
  getManageSubscriptionUrl,
  getPaymentLegalCopy,
  getPricingUnavailableMessage,
  getStoreDisplayName,
  isNativeStorePlatform,
} from "@/lib/store-copy";

type PlanOption = {
  id: IAPPlan;
  name: string;
  period: string;
  popular?: boolean;
};

const PLANS: PlanOption[] = [
  {
    id: "monthly",
    name: "Monthly",
    period: "/month",
  },
  {
    id: "annual",
    name: "Annual",
    period: "/year",
    popular: true,
  },
];

function formatCurrencyFromMicros(
  priceAmountMicros: number,
  currencyCode: string,
): string {
  const amount = priceAmountMicros / 1_000_000;

  try {
    return new Intl.NumberFormat(undefined, {
      style: "currency",
      currency: currencyCode,
    }).format(amount);
  } catch {
    return `${currencyCode} ${amount.toFixed(2)}`;
  }
}

export default function PaywallScreen() {
  const router = useRouter();
  const { user } = useAuthContext();
  const [selectedPlan, setSelectedPlan] = useState<IAPPlan>("annual");
  const [purchasing, setPurchasing] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const [products, setProducts] = useState<IAPProduct[]>([]);
  const [productsLoading, setProductsLoading] = useState(isNativeStorePlatform());
  const [productsUnavailable, setProductsUnavailable] = useState(false);
  const [subscriptionState, setSubscriptionState] = useState<Awaited<
    ReturnType<typeof getSubscriptionState>
  > | null>(null);
  const [subscriptionLoading, setSubscriptionLoading] = useState(true);
  const [subscriptionVerificationPending, setSubscriptionVerificationPending] =
    useState(false);

  // Load subscription state and StoreKit products on mount
  useEffect(() => {
    let isMounted = true;

    const loadProducts = async (): Promise<IAPProduct[]> => {
      if (!isNativeStorePlatform()) {
        if (isMounted) {
          setProducts([]);
          setProductsLoading(false);
          setProductsUnavailable(true);
        }
        return [];
      }

      if (isMounted) {
        setProductsLoading(true);
        setProductsUnavailable(false);
      }

      try {
        const storeProducts = await loadIAPProducts();
        const monthlyProduct = storeProducts.find(
          (product) => product.productId === IAP_PRODUCT_IDS.monthly,
        );
        const annualProduct = storeProducts.find(
          (product) => product.productId === IAP_PRODUCT_IDS.annual,
        );

        console.log("[Paywall] StoreKit products fetched:", {
          count: storeProducts.length,
          monthlyReturned: Boolean(monthlyProduct),
          monthlyProductId: monthlyProduct?.productId ?? null,
          monthlyDisplayPrice:
            monthlyProduct?.displayPrice ?? monthlyProduct?.price ?? null,
          annualReturned: Boolean(annualProduct),
          annualProductId: annualProduct?.productId ?? null,
          annualDisplayPrice:
            annualProduct?.displayPrice ?? annualProduct?.price ?? null,
        });

        if (isMounted) {
          setProducts(storeProducts);
          setProductsUnavailable(!monthlyProduct || !annualProduct);
          console.log("[Paywall] Paywall product state updated:", {
            productCount: storeProducts.length,
            monthlyStateUpdated: Boolean(monthlyProduct),
            annualStateUpdated: Boolean(annualProduct),
          });
        }

        return storeProducts;
      } catch (error) {
        console.warn("[Paywall] Failed to load StoreKit products:", error);
        if (isMounted) {
          setProducts([]);
          setProductsUnavailable(true);
        }
        return [];
      } finally {
        if (isMounted) {
          setProductsLoading(false);
        }
      }
    };

    const init = async () => {
      const storeProductsPromise = loadProducts();

      if (!user) {
        setSubscriptionState(null);
        setSubscriptionLoading(false);
        await storeProductsPromise;
        return;
      }

      setSubscriptionLoading(true);

      try {
        // Load cached state first.
        // Only show it immediately if it is already StoreKit-verified active —
        // so the user never sees a stale "Free Trial Ended" flash while the
        // StoreKit entitlement check is still in progress.
        const cached = await getSubscriptionState(user.id);
        if (isMounted && cached.status === "active" && cached.iapVerified) {
          setSubscriptionState(cached);
        }
        if (
          isMounted &&
          cached.status !== "active" &&
          hasPriorSubscriptionEvidence(cached)
        ) {
          setSubscriptionVerificationPending(true);
        }

        await storeProductsPromise;
        await refreshSubscriptionStatus(cached);
      } catch (error) {
        console.error("[Paywall] Initialisation error:", error);
      } finally {
        if (isMounted) setSubscriptionLoading(false);
      }
    };

    init();

    return () => {
      isMounted = false;
    };
  }, [user?.id]);

  const monthlyProduct = useMemo(
    () =>
      products.find(
        (product) => product.productId === IAP_PRODUCT_IDS.monthly,
      ) ?? null,
    [products],
  );

  const annualProduct = useMemo(
    () =>
      products.find(
        (product) => product.productId === IAP_PRODUCT_IDS.annual,
      ) ?? null,
    [products],
  );

  useEffect(() => {
    console.log("[Paywall] Render price state:", {
      monthlyProductId: monthlyProduct?.productId ?? null,
      monthlyDisplayPrice:
        monthlyProduct?.displayPrice ?? monthlyProduct?.price ?? null,
      annualProductId: annualProduct?.productId ?? null,
      annualDisplayPrice:
        annualProduct?.displayPrice ?? annualProduct?.price ?? null,
      productsLoading,
      productsUnavailable,
    });
  }, [monthlyProduct, annualProduct, productsLoading, productsUnavailable]);

  const annualSavings = useMemo(() => {
    if (!monthlyProduct || !annualProduct) return null;
    if (
      monthlyProduct.priceAmountMicros <= 0 ||
      annualProduct.priceAmountMicros <= 0
    ) {
      return null;
    }

    const yearlyMonthlyCost = monthlyProduct.priceAmountMicros * 12;
    const savingsMicros = yearlyMonthlyCost - annualProduct.priceAmountMicros;

    if (savingsMicros <= 0) return null;

    const currencyCode =
      annualProduct.priceCurrencyCode || monthlyProduct.priceCurrencyCode;

    return `Save ${formatCurrencyFromMicros(savingsMicros, currencyCode)}`;
  }, [monthlyProduct, annualProduct]);

  const trialDaysLeft = subscriptionState
    ? getTrialDaysLeft(subscriptionState)
    : 0;
  const isTrial = subscriptionState?.status === "trial";
  const isActive = subscriptionState?.status === "active";
  const isExpired =
    subscriptionState?.status === "expired" ||
    subscriptionState?.status === "cancelled";
  const isCheckingSubscription =
    subscriptionLoading || subscriptionVerificationPending;
  const activeSubscriptionSummary = getActiveSubscriptionSummary({
    subscriptionState,
    productsByPlan: {
      monthly: monthlyProduct,
      annual: annualProduct,
    },
  });
  const effectiveSelectedPlan =
    isActive && subscriptionState?.plan ? subscriptionState.plan : selectedPlan;
  const selectedProduct =
    effectiveSelectedPlan === "monthly" ? monthlyProduct : annualProduct;
  const canPurchase =
    isNativeStorePlatform() &&
    Boolean(user) &&
    !productsLoading &&
    !productsUnavailable &&
    Boolean(selectedProduct);

  const displayPrice = (plan: PlanOption): string | null => {
    const product = plan.id === "monthly" ? monthlyProduct : annualProduct;
    return product?.displayPrice ?? product?.price ?? null;
  };

  useEffect(() => {
    if (subscriptionState?.status === "active" && subscriptionState.plan) {
      setSelectedPlan(subscriptionState.plan);
    }
  }, [subscriptionState?.status, subscriptionState?.plan]);

  const resolveVerificationFallback = async (
    cachedState: Awaited<ReturnType<typeof getSubscriptionState>> | null,
  ) => {
    let hasDeviceEntitlement = false;

    if (isNativeStorePlatform()) {
      try {
        const entitlement = await checkCurrentEntitlement();
        hasDeviceEntitlement = hasMatchingActiveEntitlement({
          subscriptionState: cachedState,
          entitlement,
        });
      } catch (error) {
        console.warn("[Paywall] Device entitlement check failed:", error);
      }
    }

    setSubscriptionVerificationPending(
      shouldShowSubscriptionCheckingState({
        subscriptionState: cachedState,
        verificationFailed: true,
        hasDeviceEntitlement,
      }),
    );
  };

  const refreshSubscriptionStatus = async (
    cachedState?: Awaited<ReturnType<typeof getSubscriptionState>> | null,
  ) => {
    if (!user) return;

    setSubscriptionLoading(true);
    setSubscriptionVerificationPending(false);

    const fallbackState = cachedState ?? (await getSubscriptionState(user.id));

    try {
      const serverSession = await restoreDriverSessionCloud();

      if (serverSession.success && serverSession.driver) {
        const refreshed = await syncSubscriptionFromServer({
          userId: serverSession.driver.localUserId,
          status: serverSession.driver.subscriptionStatus,
          trialStartDate:
            serverSession.driver.trialStartDate ?? serverSession.driver.createdAt,
          trialEndDate: serverSession.driver.trialEndDate,
          subscriptionId: serverSession.driver.subscriptionId,
          currentPeriodEnd: serverSession.driver.currentPeriodEnd,
          plan: serverSession.driver.subscriptionPlan,
          source: "session",
        });

        setSubscriptionState(refreshed);
        setSubscriptionVerificationPending(false);
        if (refreshed.plan) {
          setSelectedPlan(refreshed.plan);
        }
        return;
      }

      setSubscriptionState(fallbackState);
      if (fallbackState?.plan) {
        setSelectedPlan(fallbackState.plan);
      }
      await resolveVerificationFallback(fallbackState);
    } catch (error) {
      console.warn("[Paywall] Subscription refresh failed:", error);
      setSubscriptionState(fallbackState);
      if (fallbackState?.plan) {
        setSelectedPlan(fallbackState.plan);
      }
      await resolveVerificationFallback(fallbackState);
    } finally {
      setSubscriptionLoading(false);
    }
  };

  // ─── Subscribe ──────────────────────────────────────────────────────────────

  const handleSubscribe = async () => {
    if (!user) return;

    if (!isNativeStorePlatform()) {
      Alert.alert(
        "Store Unavailable",
        "Subscriptions are managed through the App Store on iOS and Google Play on Android.",
      );
      return;
    }

    if (!selectedProduct) {
      Alert.alert(
        "Subscription Unavailable",
        Platform.OS === "android"
          ? "We couldn't load the latest Google Play pricing right now. Please try again in a moment."
          : "We couldn't load the latest App Store pricing right now. Please try again in a moment.",
      );
      return;
    }

    const authSession = await getAuthSession();

    if (!authSession?.appAccountToken) {
      Alert.alert(
        "Session Refresh Required",
        "Please sign out and sign back into this Drive Legal account before purchasing.",
      );
      return;
    }

    setPurchasing(true);

    try {
      const result = await purchasePlan(
        selectedPlan,
        authSession.appAccountToken,
      );

      if (result.success) {
        // appAccountToken is not reliably returned by react-native-iap after
        // purchase — do not block on it here. syncSubscriptionToCloud below
        // is verified server-side via the authenticated session token, which
        // is the real proof of identity.

        const currentPeriodEnd = new Date(
          result.plan === "annual"
            ? new Date(result.purchaseTime).setFullYear(
                new Date(result.purchaseTime).getFullYear() + 1,
              )
            : new Date(result.purchaseTime).setMonth(
                new Date(result.purchaseTime).getMonth() + 1,
              ),
        ).toISOString();

        const serverResult = await syncSubscriptionToCloud({
          status: "active",
          plan: result.plan,
          subscriptionId: String(
            result.originalTransactionId ?? result.transactionId,
          ),
          currentPeriodEnd,
          appAccountToken: result.appAccountToken,
          store: result.store,
        });

        if (!serverResult.success) {
          throw new Error(
            serverResult.error ??
              (Platform.OS === "android"
                ? "Your Google Play purchase completed, but Drive Legal could not confirm it for this account. Stay signed into this account and tap Restore Purchases, or contact support."
                : "Your App Store purchase completed, but Drive Legal could not confirm it for this account. Stay signed into this account and tap Restore Purchases, or contact support."),
          );
        }

        if (serverResult.subscriptionStatus !== "active") {
          throw new Error(
            Platform.OS === "android"
              ? "Google Play did not confirm an active subscription for this Google Play account. Please open Manage Subscription to verify billing status or tap Restore Purchase again."
              : "Apple did not confirm an active subscription for this Apple ID. Please open Manage Subscription to verify billing status or tap Restore Purchase again.",
          );
        }

        await syncSubscriptionFromServer({
          userId: user.id,
          status: serverResult.subscriptionStatus ?? "active",
          trialStartDate: subscriptionState?.trialStartDate,
          trialEndDate: subscriptionState?.trialEndDate,
          subscriptionId: serverResult.subscriptionId,
          currentPeriodEnd: serverResult.currentPeriodEnd,
          plan: serverResult.subscriptionPlan,
          iapVerified: true,
          source: "purchase",
        });

        const updated = await getSubscriptionState(user.id);
        setSubscriptionState(updated);
        setSelectedPlan(result.plan);

        Alert.alert(
          "Subscription Active ✓",
          `Your ${result.plan} plan is now active. Thank you for subscribing to Drive Legal.`,
          [
            {
              text: "Continue",
              onPress: () => {
                void (async () => {
                  await refreshSubscriptionStatus();
                  router.replace("/(tabs)");
                })();
              },
            },
          ],
        );
      } else {
        const failure = result as {
          success: false;
          cancelled: boolean;
          error: string;
        };
        if (!failure.cancelled) {
          Alert.alert("Purchase Failed", failure.error);
        }
        // If cancelled, user dismissed the payment sheet — no action needed
      }
    } catch (error: any) {
      Alert.alert(
        "Purchase Error",
        error?.message ?? "An unexpected error occurred. Please try again.",
      );
    } finally {
      setPurchasing(false);
    }
  };

  // ─── Restore ────────────────────────────────────────────────────────────────

  const handleRestore = async () => {
    if (!user) return;

    if (!isNativeStorePlatform()) {
      Alert.alert(
        "Store Unavailable",
        "Restore Purchase is available on iOS and Android devices.",
      );
      return;
    }

    const authSession = await getAuthSession();

    if (!authSession?.appAccountToken) {
      Alert.alert(
        "Session Refresh Required",
        "Please sign out and sign back into this Drive Legal account before restoring purchases.",
      );
      return;
    }

    setRestoring(true);

    try {
      const entitlement = await checkCurrentEntitlement();

      if (entitlement.isActive && entitlement.plan) {
        // appAccountToken is not reliably returned by getAvailablePurchases(),
        // so restore is no longer blocked on it. The authenticated session
        // (sessionToken, verified server-side) is the real proof of identity.

        const serverResult = await syncSubscriptionToCloud({
          status: "active",
          plan: entitlement.plan,
          subscriptionId: String(
            entitlement.originalTransactionId ??
              entitlement.transactionId ??
              entitlement.plan,
          ),
          currentPeriodEnd: entitlement.expiryDate?.toISOString() ?? null,
          appAccountToken: entitlement.appAccountToken,
          store: entitlement.store,
        });

        if (!serverResult.success) {
          throw new Error(
            serverResult.error ??
              (Platform.OS === "android"
                ? "Drive Legal could not confirm this Google Play subscription for the authenticated account."
                : "Drive Legal could not confirm this Apple subscription for the authenticated account."),
          );
        }

        if (serverResult.subscriptionStatus !== "active") {
          throw new Error(
            Platform.OS === "android"
              ? "Google Play did not confirm an active subscription for this Google Play account."
              : "Apple did not confirm an active subscription for this Apple ID.",
          );
        }

        await syncSubscriptionFromServer({
          userId: user.id,
          status: serverResult.subscriptionStatus ?? "active",
          trialStartDate: subscriptionState?.trialStartDate,
          trialEndDate: subscriptionState?.trialEndDate,
          subscriptionId: serverResult.subscriptionId,
          currentPeriodEnd: serverResult.currentPeriodEnd,
          plan: serverResult.subscriptionPlan,
          iapVerified: true,
          source: "restore",
        });

        const updated = await getSubscriptionState(user.id);
        setSubscriptionState(updated);
        setSelectedPlan(entitlement.plan);

        Alert.alert(
          "Subscription Restored ✓",
          "Your previous subscription has been restored.",
          [
            {
              text: "Continue",
              onPress: () => {
                void (async () => {
                  await refreshSubscriptionStatus();
                  router.replace("/(tabs)");
                })();
              },
            },
          ],
        );
      } else {
        Alert.alert(
          "No Active Subscription",
          Platform.OS === "android"
            ? "We couldn't find an active subscription on this Google Play account. If you believe this is an error, please contact support."
            : "We couldn't find an active subscription on this Apple ID. If you believe this is an error, please contact support.",
        );
      }
    } catch (error: any) {
      Alert.alert(
        "Restore Failed (Debug)",
        error?.message ?? "Unknown error — no message provided.",
      );
    } finally {
      setRestoring(false);
    }
  };

  const handleManageSubscription = async () => {
    if (Platform.OS === "android") {
      try {
        await Linking.openURL(getManageSubscriptionUrl());
      } catch {
        Alert.alert(
          "Unable to Open",
          "Please open your Google Play subscription settings from the Play Store.",
        );
      }
      return;
    }

    try {
      await showManageSubscriptionsIOS();
    } catch {
      try {
        await Linking.openURL(getManageSubscriptionUrl());
      } catch {
        Alert.alert(
          "Unable to Open",
          "Please open your Apple ID subscription settings from the App Store.",
        );
      }
    }
  };

  // ─── Render ─────────────────────────────────────────────────────────────────

  return (
    <ScreenContainer
      containerClassName="bg-[#003366]"
      safeAreaClassName="bg-[#003366]"
      edges={["top", "bottom", "left", "right"]}
    >
      <ScrollView
        style={{ flex: 1, backgroundColor: "#003366" }}
        contentContainerStyle={{ flexGrow: 1, backgroundColor: "#003366" }}
      >
        {/* Header */}
        <View
          style={{
            paddingHorizontal: 20,
            paddingTop: 12,
            alignItems: "flex-start",
          }}
        >
          <TouchableOpacity
            onPress={() => {
              if (router.canGoBack()) {
                router.back();
              } else {
                router.replace("/(tabs)/more");
              }
            }}
            style={{ paddingVertical: 8, paddingHorizontal: 4 }}
          >
            <Text style={{ color: "#FFFFFF", fontSize: 16, fontWeight: "700" }}>
              ‹ Back
            </Text>
          </TouchableOpacity>
        </View>

        {/* Logo */}
        <View
          style={{ alignItems: "center", paddingTop: 40, paddingBottom: 24 }}
        >
          <Image
            source={require("@/assets/images/icon.png")}
            style={{
              width: 64,
              height: 64,
              borderRadius: 16,
              marginBottom: 16,
            }}
            resizeMode="cover"
          />
          <Text
            style={{
              color: "#FFFFFF",
              fontSize: 22,
              fontWeight: "800",
              letterSpacing: 2,
            }}
          >
            <Text style={{ color: "#FFFFFF" }}>DRIVE </Text>
            <Text style={{ color: "#4ADE80" }}>LEGAL</Text>
          </Text>
          <Text
            style={{
              color: "#8AACDA",
              fontSize: 10,
              letterSpacing: 1.5,
              marginTop: 4,
            }}
          >
            DRIVER LOGBOOK
          </Text>
        </View>

        {/* Subscription Status */}
        <View style={{ paddingHorizontal: 24, marginBottom: 24 }}>
          {isCheckingSubscription ? (
            <View
              style={{
                backgroundColor: "rgba(255,255,255,0.08)",
                borderRadius: 12,
                padding: 16,
                alignItems: "center",
              }}
            >
              {subscriptionLoading ? (
                <ActivityIndicator color="#FFFFFF" />
              ) : (
                <>
                  <Text
                    style={{
                      color: "#FFFFFF",
                      fontSize: 14,
                      fontWeight: "700",
                      textAlign: "center",
                      marginBottom: 4,
                    }}
                  >
                    Checking your subscription…
                  </Text>
                  <Text
                    style={{
                      color: "#D1D5DB",
                      fontSize: 12,
                      textAlign: "center",
                      lineHeight: 18,
                    }}
                  >
                    We’re confirming your {getStoreDisplayName()} status. This can take a
                    moment.
                  </Text>
                </>
              )}
            </View>
          ) : isTrial ? (
            <View
              style={{
                backgroundColor: "rgba(34,197,94,0.15)",
                borderRadius: 12,
                padding: 16,
                borderWidth: 1,
                borderColor: "rgba(34,197,94,0.3)",
              }}
            >
              <Text
                style={{
                  color: "#86EFAC",
                  fontSize: 14,
                  fontWeight: "700",
                  textAlign: "center",
                  marginBottom: 4,
                }}
              >
                ✓ Free Trial Active
              </Text>
              <Text
                style={{
                  color: "#D1D5DB",
                  fontSize: 12,
                  textAlign: "center",
                  lineHeight: 18,
                }}
              >
                You have {trialDaysLeft} day{trialDaysLeft !== 1 ? "s" : ""}{" "}
                remaining in your 21-day free trial.
              </Text>
            </View>
          ) : isActive ? (
            <View
              style={{
                backgroundColor: "rgba(34,197,94,0.15)",
                borderRadius: 12,
                padding: 16,
                borderWidth: 1,
                borderColor: "rgba(34,197,94,0.3)",
              }}
            >
              <Text
                style={{
                  color: "#86EFAC",
                  fontSize: 14,
                  fontWeight: "700",
                  textAlign: "center",
                }}
              >
                ✓ Subscription Active
              </Text>
            </View>
          ) : isExpired ? (
            <View
              style={{
                backgroundColor: "rgba(239,68,68,0.15)",
                borderRadius: 12,
                padding: 16,
                borderWidth: 1,
                borderColor: "rgba(239,68,68,0.3)",
              }}
            >
              <Text
                style={{
                  color: "#FCA5A5",
                  fontSize: 14,
                  fontWeight: "700",
                  textAlign: "center",
                  marginBottom: 4,
                }}
              >
                ⏰ Free Trial Ended
              </Text>
              <Text
                style={{
                  color: "#D1D5DB",
                  fontSize: 12,
                  textAlign: "center",
                  lineHeight: 18,
                }}
              >
                Your free trial has expired. Subscribe to continue logging your
                driving hours.
              </Text>
            </View>
          ) : null}
        </View>

        {/* Plan Options */}
        <View style={{ paddingHorizontal: 24, marginBottom: 24 }}>
          <Text
            style={{
              color: "#FFFFFF",
              fontSize: 18,
              fontWeight: "700",
              marginBottom: 16,
              textAlign: "center",
            }}
          >
            {isCheckingSubscription
              ? "Checking your subscription..."
              : isActive
                ? "Manage Subscription"
                : "Choose Your Plan"}
          </Text>
          {isCheckingSubscription ? (
            <View
              style={{
                backgroundColor: "rgba(255,255,255,0.05)",
                borderRadius: 16,
                padding: 16,
                borderWidth: 1,
                borderColor: "rgba(255,255,255,0.1)",
              }}
            >
              <Text
                style={{
                  color: "#D1D5DB",
                  fontSize: 13,
                  textAlign: "center",
                  lineHeight: 20,
                }}
              >
                Please wait while Drive Legal verifies your existing {getStoreDisplayName()}
                subscription before showing billing options.
              </Text>
            </View>
          ) : (
            <>
              {isActive && (
               <View
                 style={{
                   backgroundColor: "rgba(255,255,255,0.05)",
                   borderRadius: 16,
                   padding: 16,
                   borderWidth: 1,
                   borderColor: "rgba(255,255,255,0.1)",
                   marginBottom: 12,
                 }}
               >
                 <Text
                   style={{
                     color: "#FFFFFF",
                     fontSize: 14,
                     fontWeight: "700",
                     textAlign: "center",
                     marginBottom: 8,
                   }}
                 >
                   Current Plan:{" "}
                   {activeSubscriptionSummary.planLabel ?? "Subscription"}
                 </Text>
                 <Text
                   style={{
                     color: "#D1D5DB",
                     fontSize: 13,
                     textAlign: "center",
                     marginBottom: 4,
                   }}
                 >
                   Price: {activeSubscriptionSummary.priceLabel ?? "Unavailable"}
                 </Text>
                 <Text
                   style={{
                     color: "#8AACDA",
                     fontSize: 12,
                     textAlign: "center",
                     marginBottom: 14,
                   }}
                 >
                   Renewal Date:{" "}
                   {activeSubscriptionSummary.renewalLabel ?? "Unavailable"}
                 </Text>
                 <TouchableOpacity
                   onPress={handleManageSubscription}
                   style={{
                     backgroundColor: "#5980E9",
                     borderRadius: 14,
                     paddingVertical: 16,
                     alignItems: "center",
                     shadowColor: "#5980E9",
                     shadowOffset: { width: 0, height: 4 },
                     shadowOpacity: 0.3,
                     shadowRadius: 8,
                     elevation: 6,
                   }}
                 >
                   <Text
                     style={{ color: "#FFFFFF", fontSize: 16, fontWeight: "800" }}
                   >
                     Manage Subscription
                   </Text>
                 </TouchableOpacity>
               </View>
              )}
              {!productsLoading && productsUnavailable && (
               <View
                 style={{
                    backgroundColor: "rgba(239,68,68,0.15)",
                   borderRadius: 12,
                   padding: 12,
                   borderWidth: 1,
                   borderColor: "rgba(239,68,68,0.3)",
                   marginBottom: 12,
                 }}
               >
                 <Text
                   style={{
                     color: "#FCA5A5",
                     fontSize: 12,
                     textAlign: "center",
                     lineHeight: 18,
                   }}
                 >
                   {getPricingUnavailableMessage()}
                 </Text>
               </View>
              )}

              {PLANS.map((plan) => {
                const isSelected = effectiveSelectedPlan === plan.id;
                const isActiveSelection =
                  isActive && subscriptionState?.plan === plan.id;
                const product =
                  plan.id === "monthly" ? monthlyProduct : annualProduct;
                const planPrice = displayPrice(plan);
                const showUnavailable = !productsLoading && !product;

                return (
                  <TouchableOpacity
                    key={plan.id}
                    onPress={() => setSelectedPlan(plan.id)}
                    disabled={isActive || productsLoading || showUnavailable}
                    style={{
                      backgroundColor: isActiveSelection
                        ? "rgba(34,197,94,0.15)"
                        : isSelected
                          ? "rgba(89,128,233,0.2)"
                          : "rgba(255,255,255,0.05)",
                      borderRadius: 16,
                      padding: 20,
                      paddingLeft: 54,
                      marginBottom: 12,
                      borderWidth: 2,
                      borderColor: isActiveSelection
                        ? "#22C55E"
                        : isSelected
                          ? "#5980E9"
                          : "rgba(255,255,255,0.1)",
                      position: "relative",
                      opacity: productsLoading || showUnavailable ? 0.75 : 1,
                    }}
                  >
                    {plan.popular && (
                      <View
                        style={{
                          position: "absolute",
                          top: -10,
                          right: 16,
                          backgroundColor: "#4ADE80",
                          borderRadius: 8,
                          paddingHorizontal: 10,
                          paddingVertical: 3,
                        }}
                      >
                        <Text
                          style={{
                            color: "#003366",
                            fontSize: 10,
                            fontWeight: "800",
                          }}
                        >
                          BEST VALUE
                        </Text>
                      </View>
                    )}
                    <View
                      style={{
                        flexDirection: "row",
                        alignItems: "center",
                        justifyContent: "space-between",
                        width: "100%",
                      }}
                    >
                      <View>
                        <Text
                          style={{
                            color: "#FFFFFF",
                            fontSize: 16,
                            fontWeight: "700",
                          }}
                        >
                          {plan.name}
                        </Text>
                        {plan.id === "annual" && annualSavings && (
                          <Text
                            style={{
                              color: "#4ADE80",
                              fontSize: 12,
                              fontWeight: "600",
                              marginTop: 2,
                            }}
                          >
                            {annualSavings}
                          </Text>
                        )}
                      </View>
                      <View
                        style={{
                          alignItems: "flex-end",
                          flexShrink: 1,
                          marginLeft: 12,
                        }}
                      >
                        {isActiveSelection && (
                          <Text
                            style={{
                              color: "#86EFAC",
                              fontSize: 11,
                              fontWeight: "800",
                              marginBottom: 4,
                            }}
                          >
                            ✓ ACTIVE
                          </Text>
                        )}
                        {productsLoading ? (
                          <View style={{ alignItems: "flex-end" }}>
                            <ActivityIndicator color="#FFFFFF" size="small" />
                            <Text
                              style={{
                                color: "#8AACDA",
                                fontSize: 11,
                                marginTop: 4,
                              }}
                            >
                              Loading price…
                            </Text>
                          </View>
                        ) : planPrice ? (
                          <Text
                            numberOfLines={1}
                            adjustsFontSizeToFit
                            minimumFontScale={0.8}
                            style={{
                              color: "#FFFFFF",
                              fontSize: 18,
                              fontWeight: "800",
                              textAlign: "right",
                            }}
                          >
                            {planPrice}
                          </Text>
                        ) : (
                          <Text
                            style={{
                              color: "#FCA5A5",
                              fontSize: 13,
                              fontWeight: "700",
                              textAlign: "right",
                            }}
                          >
                            Price unavailable
                          </Text>
                        )}
                        <Text style={{ color: "#8AACDA", fontSize: 11 }}>
                          {plan.period}
                        </Text>
                      </View>
                    </View>
                    {/* Radio indicator */}
                    <View
                      style={{
                        position: "absolute",
                        top: 20,
                        left: 20,
                        width: 20,
                        height: 20,
                        borderRadius: 10,
                        borderWidth: 2,
                        borderColor: isActiveSelection
                          ? "#22C55E"
                          : isSelected
                            ? "#5980E9"
                            : "#4A6AB0",
                        alignItems: "center",
                        justifyContent: "center",
                      }}
                    >
                      {isActiveSelection ? (
                        <Text
                          style={{
                            color: "#22C55E",
                            fontSize: 12,
                            fontWeight: "900",
                          }}
                        >
                          ✓
                        </Text>
                      ) : (
                        isSelected && (
                          <View
                            style={{
                              width: 10,
                              height: 10,
                              borderRadius: 5,
                              backgroundColor: "#5980E9",
                            }}
                          />
                        )
                      )}
                    </View>
                  </TouchableOpacity>
                );
              })}
            </>
          )}
        </View>

        {/* Features */}
        {!isActive && !isCheckingSubscription && (
          <View style={{ paddingHorizontal: 24, marginBottom: 32 }}>
          <Text
            style={{
              color: "#8AACDA",
              fontSize: 12,
              fontWeight: "600",
              marginBottom: 12,
              textAlign: "center",
            }}
          >
            WHAT YOU GET
          </Text>
          {[
            "Unlimited shift logging",
            "Work time warnings & alerts (NZTA rule limits)",
            "Full history & export (CSV + PDF)",
            "70-hour fortnightly tracking",
            "Offline-first — works without internet",
            "Priority support",
          ].map((feature, i) => (
            <View
              key={i}
              style={{
                flexDirection: "row",
                alignItems: "center",
                marginBottom: 8,
              }}
            >
              <Text style={{ color: "#4ADE80", fontSize: 14, marginRight: 10 }}>
                ✓
              </Text>
              <Text style={{ color: "#D1D5DB", fontSize: 13 }}>{feature}</Text>
            </View>
          ))}
          </View>
        )}

        {/* Subscribe Button */}
        {!isActive && !isCheckingSubscription && (
          <View style={{ paddingHorizontal: 24, marginBottom: 16 }}>
            <TouchableOpacity
              onPress={handleSubscribe}
              disabled={purchasing || restoring || !canPurchase}
              style={{
                backgroundColor:
                  purchasing || restoring || !canPurchase ? "#3A5A9E" : "#5980E9",
                borderRadius: 14,
                paddingVertical: 16,
                alignItems: "center",
                shadowColor: "#5980E9",
                shadowOffset: { width: 0, height: 4 },
                shadowOpacity: 0.3,
                shadowRadius: 8,
                elevation: 6,
              }}
            >
              {purchasing ? (
                <ActivityIndicator color="#FFFFFF" />
              ) : (
                <Text
                  style={{ color: "#FFFFFF", fontSize: 16, fontWeight: "800" }}
                >
                  {productsLoading
                    ? "Loading Prices…"
                    : productsUnavailable
                      ? "Subscription Unavailable"
                      : "Subscribe Now"}
                </Text>
              )}
            </TouchableOpacity>
          </View>
        )}

        {/* Restore / Legal */}
        <View
          style={{
            paddingHorizontal: 24,
            paddingBottom: 40,
            alignItems: "center",
          }}
        >
          <TouchableOpacity
            onPress={handleRestore}
            disabled={purchasing || restoring}
            style={{ marginBottom: 12 }}
          >
            {restoring ? (
              <ActivityIndicator color="#5980E9" />
            ) : (
              <Text
                style={{ color: "#5980E9", fontSize: 13, fontWeight: "600" }}
              >
                {isActive ? "Restore / Refresh Purchase" : "Restore Purchase"}
              </Text>
            )}
          </TouchableOpacity>
          <Text
            style={{
              color: "#6B7280",
              fontSize: 10,
              textAlign: "center",
              lineHeight: 16,
            }}
          >
            {getPaymentLegalCopy()}
          </Text>
        </View>
      </ScrollView>
    </ScreenContainer>
  );
}
