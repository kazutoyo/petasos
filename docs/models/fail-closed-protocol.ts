// Formal state-machine model of petasos's Fail-closed command & settle protocol
// (src/driver.js <-> adapters/e2e/host.ts <-> adapters/e2e/index.ts).
//
// Run with: npx --yes tla-ts docs/models/fail-closed-protocol.ts
//
// Models genuine async interleavings by splitting command dispatch (`startCommand`)
// from command completion (`finishCommand*`), and models host failure recording
// separately from observation by a pending request or `settleAttempt()` (`failureObserved`).

type HostState = "running" | "failed" | "stopped";
type Verdict = "running" | "passed" | "failed";
type InFlight = "none" | "command" | "report";

let host: HostState = "running";
let inFlight: InFlight = "none";
let driverLacking = false;
let adapterRecordedUnsupported = false;
let hostEverFailed = false;
let failureObserved = false;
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

// Step 2b: Command fails with a non-UNSUPPORTED_NATIVE error (NODE_STALE, NOT_ACTIONABLE, INTERNAL)
// OR throws unsupported directly. Because every non-report reply carries `unsupported` independently
// of `code`, the adapter records `unsupported` whenever driverLacking is true.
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

// An async callback or timer in the app triggers an unsupported native call at any time.
export const asyncUnsupportedInApp = () => {
  if (host !== "running" || attemptVerdict !== "running") return;
  driverLacking = true;
};

// Host crashes, times out, or is aborted at any time (idle, mid-command, or mid-report).
// Recording the failure does NOT automatically set attemptVerdict: if a command was in flight,
// the caller observes the rejection; if idle, failureObserved stays false until settleAttempt().
export const hostCrashOrAbort = () => {
  if (host !== "running" || attemptVerdict !== "running") return;
  host = "failed";
  hostEverFailed = true;
  if (inFlight === "command") {
    failureObserved = true;
    attemptVerdict = "failed";
  } else if (inFlight === "report") {
    failureObserved = true;
  }
  inFlight = "none";
};

// Test body finishes and e2e enters settleAttempt().
// Checks unobserved idle host failure first; if running and unsupported not yet recorded, dispatches `report`.
export const beginSettle = () => {
  if (attemptVerdict !== "running" || settling || inFlight !== "none") return;
  settling = true;
  if (host === "failed" && !failureObserved) {
    failureObserved = true;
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
  if (adapterRecordedUnsupported || host === "failed") {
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

// Invariant 2 (Fail-closed on idle/active host crashes): never settle as "passed" if host ever failed.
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
