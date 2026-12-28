export interface HostManifest {
  manifestVersion?: number;
  kind?: 'prebuilt' | 'local';
  path?: string;
  name?: string;
  reactNativeCommit?: string | null;
  minGlibc?: string;
  packages: Record<string, string>;
  staticFeatureFlags?: {
    worklets?: Record<string, unknown>;
    reanimated?: Record<string, unknown>;
  };
  capabilities?: {
    deviceState?: boolean;
  };
}

export interface PackageProblem {
  id: string;
  ours: string;
  theirs: string | undefined;
  declared: boolean;
  runs: boolean;
}

export interface FeatureFlagProblem {
  id: string;
  lib: 'worklets' | 'reanimated';
  key: string;
  ours: unknown;
  theirs: unknown;
  declared: boolean;
}

export interface HostInfo {
  appRoot: string;
  set: string;
  dir: string;
  tester: string;
  compiler: string;
  usable: boolean;
  problem: string | undefined;
  manifest: HostManifest | null;
  manifestKnown: boolean;
  packages: Record<string, string>;
  problems: PackageProblem[];
  flagProblems: FeatureFlagProblem[];
  mismatchLines: string[];
  compatible: boolean;
}

export interface RequireHostOptions {
  checkCompatibility?: boolean;
  allowMismatch?: boolean;
}

export interface DeviceProfile {
  platform: 'ios' | 'android';
  width: number;
  height: number;
  scale: number;
  fontScale: number;
  insets: { top: number; bottom: number; left: number; right: number };
  colorScheme: 'light' | 'dark';
  brand: string;
  manufacturer: string;
  model: string;
  modelId: string | null;
  deviceName: string;
  designName: string | null;
  productName: string | null;
  osName: string;
  osVersion: string;
  apiLevel: number | null;
  keyboardHeight: number;
}
