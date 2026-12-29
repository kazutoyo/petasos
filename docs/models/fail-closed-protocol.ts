// Formal state-machine model of petasos's Fail-closed command & settle protocol
// (src/driver.js <-> adapters/e2e/host.ts <-> adapters/e2e/index.ts).
//
// Run with: npx --yes tla-ts docs/models/fail-closed-protocol.ts
//
// Models:
// - Async command dispatch (`startCommand`) vs completion (`finishCommandOk` / `finishCommandWithError`)
// - Recoverable caller deadline timeout (`callerTimeout`) leaving a detached in-flight command
//   that still drains on the host queue (`finishDetachedCommand`) or trips the host watchdog (`watchdogTimeout`)
// - Sticky host failure (`hostEverFailed` / `host === "failed"`) even if the test catches the error

type HostState = "running" | "failed" | "stopped";
type Verdict = "running" | "passed" | "failed";
type InFlight = "none" | "command" | "detached" | "report";

let host: HostState = "running";
let inFlight: InFlight = "none";
let driverLacking = false;
let adapterRecordedUnsupported = false;
let hostEverFailed = false;
let attemptVerdict: Verdict = "running";
let settling = false;

// Step 1: Test dispatches a command to the host.
export const startCommand = () => {
  if (host !== "running" || inFlight !== "none" || attemptVerdict !== "running" || settling) return;
  inFlight = "command";
};

// Step 2a: Command completes normally. If driverLacking was set, driver replies UNSUPPORTED_NATIVE
// with `unsupported` attached, so the adapter always records it.
export const finishCommandOk = () => {
  if (host !== "running" || inFlight !== "command") return;
  if (driverLacking) {
    adapterRecordedUnsupported = true;
  }
  inFlight = "none";
};

// Step 2b: Command fails with an error (NODE_STALE, NOT_ACTIONABLE, UNSUPPORTED_NATIVE, etc.).
// Every non-report reply carries `unsupported` independently of `code`.
export const finishCommandWithError = (newUnsupported: boolean) => {
  if (host !== "running" || inFlight !== "command") return;
  if (newUnsupported) {
    driverLacking = true;
  }
  if (driverLacking) {
    adapterRecordedUnsupported = true;
  }
  inFlight = "none";
};

// Step 2c: Post-launch caller deadline expires (< host watchdog).
// Caller receives recoverable OPERATION_TIMEOUT; host stays alive and command continues draining detached.
export const callerTimeout = () => {
  if (host !== "running" || inFlight !== "command" || attemptVerdict !== "running") return;
  inFlight = "detached";
};

// Step 2d: Detached in-flight command finishes later; late `unsupported` metadata is still recorded.
export const finishDetachedCommand = () => {
  if (host !== "running" || inFlight !== "detached") return;
  if (driverLacking) {
    adapterRecordedUnsupported = true;
  }
  inFlight = "none";
};

// An async callback or timer in the app triggers an unsupported native call at any time.
export const asyncUnsupportedInApp = () => {
  if (host !== "running" || attemptVerdict !== "running") return;
  driverLacking = true;
};

// Host crashes, watchdog expires, or abort occurs at any time (idle, mid-command, detached, or mid-report).
// Even if the test catches the rejection and continues to settleAttempt(), `host === "failed"` stays sticky.
export const hostFailureOrWatchdog = () => {
  if (host !== "running" || attemptVerdict !== "running") return;
  host = "failed";
  hostEverFailed = true;
  inFlight = "none";
};

// Test body finishes and e2e enters settleAttempt().
// If a detached command is still draining on a healthy host, settlement waits on the serialized queue.
export const beginSettle = () => {
  if (attemptVerdict !== "running" || settling || inFlight === "command" || inFlight === "detached") return;
  settling = true;
  if (host === "failed") {
    attemptVerdict = "failed";
    host = "stopped";
    settling = false;
  } else if (!adapterRecordedUnsupported && host === "running") {
    inFlight = "report";
  } else {
    attemptVerdict = adapterRecordedUnsupported || hostEverFailed ? "failed" : "passed";
    host = "stopped";
    settling = false;
  }
};

// The final `report` query returns (or failed mid-report) and settleAttempt decides the verdict.
export const finishSettleReport = () => {
  if (!settling) return;
  if (host === "running" && inFlight === "report") {
    if (driverLacking) {
      adapterRecordedUnsupported = true;
    }
    inFlight = "none";
  }
  if (adapterRecordedUnsupported || host === "failed" || hostEverFailed) {
    attemptVerdict = "failed";
  } else {
    attemptVerdict = "passed";
  }
  host = "stopped";
  settling = false;
};

// Invariant 1 (Fail-closed on unsupported native): never settle as "passed" if driverLacking was ever true.
export const failClosedNeverPasses = () => {
  return !(attemptVerdict === "passed" && driverLacking);
};

// Invariant 2 (Fail-closed on sticky host failure): never settle as "passed" if host ever failed, even if caught.
export const passedNeverHadHostFailure = () => {
  return !(attemptVerdict === "passed" && hostEverFailed);
};

// Invariant 3 (No stuck pending command): once host is failed or stopped, nothing stays in flight.
export const noStuckCommandAfterTermination = () => {
  return host === "running" || inFlight === "none";
};

// Invariant 4 (Clean verdict): once verdict is final, settling is finished and host is not running.
export const settledImpliesStopped = () => {
  return attemptVerdict === "running" || (!settling && host !== "running" && inFlight === "none");
};
