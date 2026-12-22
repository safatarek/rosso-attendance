import { Capacitor, registerPlugin, type PluginListenerHandle } from "@capacitor/core";

export type TrackerStatus = {
  permission: "always" | "whileUsing" | "denied" | "notAsked";
  /** False when the phone only shares a rough area, which is useless for a bubble. */
  precise: boolean;
  running: boolean;
  inside: boolean | null;
  /** Signals waiting for internet. */
  queued: number;
  /** Android only: whether the system may put the app to sleep. */
  batteryLimited: boolean;
  /** Android only: permission will be taken away if the app is not opened for months. */
  unusedLimited?: boolean;
};

export type TrackerConfig = { apiBase: string; lat: number; lng: number; radiusM: number; heartbeatMin: number; title: string; text: string };

export interface RossoTracker {
  getToken(): Promise<{ token: string | null }>;
  setToken(o: { token: string | null }): Promise<void>;
  start(c: TrackerConfig): Promise<void>;
  stop(): Promise<void>;
  status(): Promise<TrackerStatus>;
  askPermission(): Promise<TrackerStatus>;
  askBattery(): Promise<void>;
  askUnused(): Promise<void>;
  openSettings(): Promise<void>;
  addListener(event: "change", fn: () => void): Promise<PluginListenerHandle>;
}

export const isNative = Capacitor.isNativePlatform();
export const platform = Capacitor.getPlatform() as "ios" | "android" | "web";
export const Tracker = registerPlugin<RossoTracker>("RossoTracker");
