import { chromium } from "playwright";

// Chromium reports device-pixel content boxes at the browser process scale.
// Emulating only the page DPR gives canvas pens and backing stores different scales.
export async function openPreviewBrowser(deviceScaleFactor) {
  const browser = await chromium.launch({
    headless: true,
    // LCD text bakes the host's subpixel layout into otherwise neutral labels.
    args: [`--force-device-scale-factor=${deviceScaleFactor}`, "--disable-lcd-text"],
  });
  try {
    const context = await browser.newContext({
      locale: "en-US",
      colorScheme: "dark",
      deviceScaleFactor,
      reducedMotion: "reduce",
    });
    return { browser, context };
  } catch (error) {
    await browser.close();
    throw error;
  }
}
