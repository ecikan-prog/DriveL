import React from "react";
import { Platform, StatusBar, StyleSheet, View } from "react-native";
import { useSafeAreaInsets, Edge } from "react-native-safe-area-context";

interface ScreenContainerProps {
  children?: React.ReactNode;
  edges?: Edge[];
  style?: object;
  containerClassName?: string;
  safeAreaClassName?: string;
  /**
   * Stack screens that omit the bottom edge still need Android navigation-bar
   * clearance. Tab screens leave this off because the tab bar already insets.
   */
  androidSafeBottom?: boolean;
}

function resolveAndroidInset(edge: "top" | "bottom", reported: number): number {
  if (Platform.OS !== "android") {
    return reported;
  }

  if (reported > 0) {
    return reported;
  }

  if (edge === "top") {
    return StatusBar.currentHeight ?? 24;
  }

  // 3-button navigation bars are typically 48dp when the inset is missing.
  return 48;
}

export function ScreenContainer({
  children,
  edges = ["top", "bottom", "left", "right"],
  style,
  containerClassName,
  safeAreaClassName,
  androidSafeBottom = false,
}: ScreenContainerProps) {
  const insets = useSafeAreaInsets();
  const flatStyle = (StyleSheet.flatten(style) ?? {}) as {
    backgroundColor?: string;
  };
  const backgroundColor =
    typeof flatStyle.backgroundColor === "string"
      ? flatStyle.backgroundColor
      : undefined;

  const includeBottom =
    edges.includes("bottom") ||
    (Platform.OS === "android" && androidSafeBottom);

  const paddingStyle = {
    paddingTop: edges.includes("top")
      ? resolveAndroidInset("top", insets.top)
      : 0,
    paddingBottom: includeBottom
      ? resolveAndroidInset("bottom", insets.bottom)
      : 0,
    paddingLeft: edges.includes("left") ? insets.left : 0,
    paddingRight: edges.includes("right") ? insets.right : 0,
  };

  return (
    <View
      style={[styles.container, backgroundColor ? { backgroundColor } : null]}
      className={containerClassName}
    >
      <View
        style={[
          { flex: 1 },
          backgroundColor ? { backgroundColor } : null,
          paddingStyle,
          style,
        ]}
        className={safeAreaClassName}
      >
        {children}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: "#ffffff" },
});
