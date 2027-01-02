import type {
  ContractEntry,
  ContractFile,
  ContractMismatch,
  ContractShape,
  NativeCoverageVerification,
} from './types.d.ts';

export type {
  ContractShape,
  ContractEntry,
  ContractMismatch,
  ContractFile,
  NativeCoverageVerification,
};

/** Validate a ContractShape object recursively. */
export function validateContractShape(shape: unknown, path?: string): ContractShape;

/** Check whether a ContractShape contains any literal expected value. */
export function shapeHasLiteralValue(shape: ContractShape): boolean;

/** Parse and validate a contract file (either ContractEntry[] or {version?: 1, allowValues?: string[], entries: ContractEntry[]}). */
export function parseContracts(raw: unknown): {entries: ContractEntry[], allowValues: string[]};

/**
 * Wrap a native module object so calls (sync and Promise-returning) record privacy-safe shapes.
 * Safe to use in React Native / Hermes on a real device or in Node tests.
 */
export function instrumentModule<T extends object>(
  moduleName: string,
  target: T,
  recorder: {record: (module: string, method: string, result: unknown, meta?: {error?: unknown}) => void},
): T;

/** Extract a deterministic structural shape from a JS value. */
export function shapeOf(
  value: unknown,
  options?: {allowValues?: boolean, maxDepth?: number},
): ContractShape;

/** Create a contract recorder for native module calls. */
export function createRecorder(
  options?: {allowValues?: Iterable<string> | boolean, source?: 'device' | 'native-source' | 'simplified'},
): {
  record(module: string, method: string, result: unknown, meta?: {error?: unknown}): void;
  entries(): ContractEntry[];
};

/** Compare expected (device-recorded) contracts against actual (petasos mock) contracts. */
export function compareContracts(
  expected: ContractEntry[],
  actual: ContractEntry[],
): {ok: boolean, checked: number, mismatches: ContractMismatch[]};

/**
 * Evaluate session native coverage against an attached contract file.
 * Only entries with `source === 'device'` count as device verification evidence.
 */
export function evaluateCoverageContracts(
  expectedEntries: ContractEntry[],
  actualEntries: ContractEntry[],
  calledMethods: Iterable<string>,
  options?: {file?: string, uncountedCalls?: number, overflow?: boolean},
): NativeCoverageVerification;
