import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(__dirname, "..");

describe("Android Play Billing configuration", () => {
  it("declares the Google Play Billing permission and versionCode 129", () => {
    const manifest = fs.readFileSync(
      path.join(ROOT, "android/app/src/main/AndroidManifest.xml"),
      "utf8",
    );
    const appJson = JSON.parse(
      fs.readFileSync(path.join(ROOT, "app.json"), "utf8"),
    );
    const buildGradle = fs.readFileSync(
      path.join(ROOT, "android/app/build.gradle"),
      "utf8",
    );

    expect(manifest).toContain("com.android.vending.BILLING");
    expect(appJson.expo.android.permissions).toContain(
      "com.android.vending.BILLING",
    );
    expect(appJson.expo.android.versionCode).toBe(129);
    expect(appJson.expo.ios.buildNumber).toBe("125");
    expect(buildGradle).toContain("versionCode 129");
    expect(buildGradle).toContain("missingDimensionStrategy 'store', 'play'");
  });
});
