import { Platform } from "react-native";
import { Stack } from "expo-router";
import { StatusBar } from "expo-status-bar";
import { SafeAreaProvider } from "react-native-safe-area-context";

import { AuthProvider } from "@/lib/auth-context";
import { ShiftProvider } from "@/lib/shift-context";

export default function RootLayout() {
  return (
    <SafeAreaProvider>
      <AuthProvider>
        <ShiftProvider>
          {Platform.OS === "android" ? (
            <StatusBar style="dark" translucent />
          ) : null}
          <Stack screenOptions={{ headerShown: false }}>
            <Stack.Screen name="login" />
            <Stack.Screen name="register" />
            <Stack.Screen name="forgot-password" />
            <Stack.Screen name="reset-password" />
            <Stack.Screen name="verify-email" />
            <Stack.Screen name="setup-pin" />
            <Stack.Screen name="pin-login" />

            <Stack.Screen name="(tabs)" />

            <Stack.Screen
              name="shift-detail"
              options={{
                headerShown: false,
                animation: "none",
                gestureEnabled: false,
              }}
            />
            <Stack.Screen name="enforcement-view" />
            <Stack.Screen name="profile" />
            <Stack.Screen name="paywall" />
            <Stack.Screen name="privacy-policy" />
            <Stack.Screen name="terms-of-service" />
          </Stack>
        </ShiftProvider>
      </AuthProvider>
    </SafeAreaProvider>
  );
}
