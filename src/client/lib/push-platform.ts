/**
 * Feature-detect Web Push and Home Screen install. iPhone/iPad only receive
 * Web Push from an installed Home Screen web app (iOS/iPadOS 16.4+).
 */

export type PushPlatform = "ios" | "android" | "desktop" | "unknown";

export type PushCapability =
  | "unsupported"
  | "install_required"
  | "ready"
  | "permission_denied"
  | "permission_prompt"
  | "enabled";

export function detectPushPlatform(input: {
  userAgent: string;
  maxTouchPoints?: number;
  platform?: string;
}): PushPlatform {
  const ua = input.userAgent;
  const iOSDevice =
    /iPad|iPhone|iPod/i.test(ua) ||
    (input.platform === "MacIntel" && (input.maxTouchPoints ?? 0) > 1);
  if (iOSDevice) return "ios";
  if (/Android/i.test(ua)) return "android";
  if (/Windows|Macintosh|Linux/i.test(ua)) return "desktop";
  return "unknown";
}

export function isStandaloneDisplay(input: {
  standalone?: boolean;
  displayModeStandalone?: boolean;
}): boolean {
  return Boolean(input.standalone || input.displayModeStandalone);
}

export function webPushSupported(input: {
  serviceWorker: boolean;
  pushManager: boolean;
  notifications: boolean;
}): boolean {
  return input.serviceWorker && input.pushManager && input.notifications;
}

export function readBrowserPushState(): {
  platform: PushPlatform;
  standalone: boolean;
  supported: boolean;
  permission: NotificationPermission | "unsupported";
} {
  const platform = detectPushPlatform({
    userAgent: typeof navigator === "undefined" ? "" : navigator.userAgent,
    maxTouchPoints: typeof navigator === "undefined" ? 0 : navigator.maxTouchPoints,
    platform: typeof navigator === "undefined" ? "" : navigator.platform,
  });
  const standalone =
    typeof window === "undefined"
      ? false
      : isStandaloneDisplay({
          standalone: Boolean((navigator as Navigator & { standalone?: boolean }).standalone),
          displayModeStandalone: window.matchMedia("(display-mode: standalone)").matches,
        });
  const supported =
    typeof window !== "undefined" &&
    webPushSupported({
      serviceWorker: "serviceWorker" in navigator,
      pushManager: "PushManager" in window,
      notifications: "Notification" in window,
    });
  const permission: NotificationPermission | "unsupported" = !supported
    ? "unsupported"
    : Notification.permission;
  return { platform, standalone, supported, permission };
}

export function describePushCapability(state: {
  platform: PushPlatform;
  standalone: boolean;
  supported: boolean;
  permission: NotificationPermission | "unsupported";
  subscriptionSaved: boolean;
}): PushCapability {
  // iOS Safari tabs have no PushManager until the Home Screen app is opened.
  if (state.platform === "ios" && !state.standalone) return "install_required";
  if (!state.supported) return "unsupported";
  if (state.permission === "denied") return "permission_denied";
  if (state.subscriptionSaved && state.permission === "granted") return "enabled";
  if (state.permission === "granted") return "ready";
  return "permission_prompt";
}

export function installGuidance(platform: PushPlatform): { title: string; steps: string[] } {
  if (platform === "ios") {
    return {
      title: "Add Landlord Gopher to your Home Screen",
      steps: [
        "Open this site in Safari (not an in-app browser).",
        "Tap the Share button, then Add to Home Screen.",
        "Open the new Landlord Gopher icon, then enable device notifications from Account.",
      ],
    };
  }
  if (platform === "android") {
    return {
      title: "Install or enable notifications",
      steps: [
        "In Chrome, tap the menu and choose Install app or Add to Home screen if you see it.",
        "Installation is optional on Android — you can enable notifications in this browser tab.",
        "When prompted, allow notifications for Landlord Gopher. You can change this later in Android settings.",
      ],
    };
  }
  return {
    title: "Enable Device Notifications",
    steps: [
      "Use a current Chrome, Edge, or Firefox window over HTTPS.",
      "Select Enable Device Notifications and allow the permission prompt.",
      "Safari on a Mac does not receive these notifications; use Chrome or Edge, or an iPhone Home Screen app.",
    ],
  };
}
