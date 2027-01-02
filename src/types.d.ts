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

export interface ContractShape {
  kind: 'null' | 'undefined' | 'boolean' | 'number' | 'string' | 'array' | 'object' | 'function' | 'error' | 'union' | 'unknown';
  value?: boolean | number | string;
  items?: ContractShape;
  keys?: Record<string, ContractShape>;
  variants?: ContractShape[];
  name?: string;
  code?: string;
  truncated?: boolean;
}

export interface ContractEntry {
  module: string;
  method: string;
  source: 'device' | 'native-source' | 'simplified';
  shape: ContractShape;
}

export interface ContractMismatch {
  module: string;
  method: string;
  path: string;
  kind: 'missing-entry' | 'error-mismatch' | 'type-mismatch' | 'missing-key' | 'value-mismatch';
  expected: string;
  actual: string;
}

export interface ContractFile {
  version?: 1;
  allowValues?: string[];
  entries: ContractEntry[];
}

export interface NativeCoverageVerification {
  status: 'verified' | 'partial' | 'mismatch' | 'unknown';
  evidence: 'device-contract' | 'contract' | 'none';
  reason: string;
  file?: string;
  checked?: number;
  matched?: number;
  deviceMatched?: number;
  mismatches?: ContractMismatch[];
  unverifiedCalls?: string[];
  sources?: {
    device: number;
    'native-source': number;
    simplified: number;
  };
}

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export type VerifyDiagnosticKind = 'clipping' | 'overlap' | 'labels' | 'replay' | 'screenshots';

export interface VerifySelectorQuery {
  testId?: string;
  label?: string;
  role?: string;
  any?: string;
}

export interface VerifyCheck {
  selector: string;
  scrollContainer?: string;
  maxScrolls: number;
  allowDisabled: boolean;
}

export interface VerifyCase {
  id: string;
  platform: 'ios' | 'android';
  device: VerifyCaseResult['device'];
  env: DeviceProfile;
}

export interface VerifyReport {
  schemaVersion: 1;
  ok: boolean;
  exitCode: 0 | 1;
  runtime: 'petasos-headless';
  disclaimer: string;
  project: string;
  matrix: {
    devices: string[];
    fontScales: number[];
  };
  warnings: Array<{ code: string; message: string }>;
  summary: {
    total: number;
    passed: number;
    failed: number;
    durationMs: number;
  };
  cases: VerifyCaseResult[];
}

export interface VerifyPlan {
  project: string;
  json: boolean;
  cases: VerifyCase[];
  checks: VerifyCheck[];
  warnings: VerifyReport['warnings'];
  matrix: VerifyReport['matrix'];
  flowPath?: string;
  secrets: Record<string, string>;
  link?: string;
  clock?: string;
  initialProps?: Record<string, unknown>;
  modules?: string;
  allowMismatch: boolean;
  concurrency: number;
  timeoutMs: number;
  settleMs: number;
  maxScrolls: number;
  colorScheme?: 'light' | 'dark';
  configPath?: string;
  artifactsDir: string;
  artifactsDefault: boolean;
  diagnostics: VerifyDiagnosticKind[];
  failOn: VerifyDiagnosticKind[];
}

export interface VerifyCaseResult {
  id: string;
  ok: boolean;
  platform: 'ios' | 'android';
  device: {
    name: string;
    model: string;
    width: number;
    height: number;
    scale: number;
    fontScale: number;
    colorScheme: 'light' | 'dark';
  };
  fontScale: number;
  durationMs: number;
  virtualMs: number;
  failure?: {
    code:
      | 'APP_CRASHED'
      | 'UNSUPPORTED_NATIVE'
      | 'FLOW_FAILED'
      | 'REACHABLE_CHECK_FAILED'
      | 'DIAGNOSTIC_FAILED'
      | 'HOST_EXITED'
      | 'TIMEOUT';
    message: string;
  };
  flow: {
    path: string | null;
    steps: number;
    ok: boolean;
    failedStep?: { step: number; command: string; message: string };
  };
  checks: VerifyCheckResult[];
  diagnostics: VerifyDiagnostic[];
  evidence: VerifyEvidence | null;
}

export interface VerifyCheckResult {
  kind: 'reachable';
  selector: string;
  ok: boolean;
  via?: 'initial' | 'scroll';
  scrollSteps: number;
  scrollMoved?: boolean;
  reason?:
    | 'unmounted'
    | 'off-screen-unreachable'
    | 'clipped'
    | 'covered'
    | 'disabled'
    | 'transparent'
    | 'zero-sized'
    | 'ambiguous'
    | 'not-a-control'
    | 'scroll-container-not-found'
    | 'scroll-container-not-scrollable';
  target?: {
    role: string;
    label?: string;
    testId?: string;
    bounds: { rect: Rect; visibleRect: Rect };
  };
  diagnosis?: TargetDiagnosis;
}

export interface TargetDiagnosis {
  mounted: boolean;
  matchCount?: number;
  matches?: Array<{
    identity: { id: string; type?: string; role: string; testId?: string; name?: string; text?: string; secure?: boolean };
    interactive: boolean;
    bounds: { rect: Rect; visibleRect: Rect; viewport: { width: number; height: number } };
    hitTest: {
      actionable: boolean | null;
      reason?: string;
      coveringView?: Record<string, unknown>;
      coveringAncestor?: Record<string, unknown>;
      coveringWindow?: { modal: boolean; frame?: Rect };
    };
    clipping: {
      clipped: boolean;
      edges: Array<'top' | 'bottom' | 'left' | 'right'>;
      visibleRatio: number;
      clippingAncestor?: { id: string; type?: string; role: string; testId?: string; rect: Rect };
    };
    scrollAncestors: Array<{
      id: string;
      testId?: string;
      horizontal: boolean;
      scrollEnabled: boolean;
      canScrollY: boolean;
      canScrollX: boolean;
      frameHeight: number;
      contentHeight: number;
    }>;
    fiber?: { ancestry: string[]; sourceAvailable: boolean; source?: { fileName: string; lineNumber?: number; columnNumber?: number } };
  }>;
}

export interface VerifyEvidence {
  screenshot: string | null;
  logs: Array<{ level: string; message: string }>;
  logsDropped: number;
  unanswered: string[];
  unsupported: string[];
  omissions: string[];
  empty: string[];
  unhandledRejections: string[];
}

export interface VerifyDiagnostic {
  kind: VerifyDiagnosticKind;
  severity: 'warning' | 'error';
  message: string;
  target?: Record<string, unknown>;
  details?: Record<string, unknown>;
}
