// Formal state-machine model of petasos's Fail-closed command & settle protocol
// (src/driver.js <-> adapters/e2e/host.ts <-> adapters/e2e/index.ts).
//
// Run with: npx --yes tla-ts docs/models/fail-closed-protocol.ts
//
// Models:
// - Async command dispatch (`startCommand`) vs completion (`finishCommandOk` / `finishCommandWithError`)
// - Recoverable caller deadline timeout (`callerTimeout`) leaving a detached in-flight command
//   that drains on the serialized queue (`finishDetachedCommand`) or trips the watchdog (`hostFailureOrWatchdog`)
// - Relaunch failure (`relaunchFailed`) recording terminal failure at attempt scope before stopping host
// - Separate adapter-recorded state (`adapterRecordedFailure`, `adapterRecordedUnsupported`) vs
//   ghost/historical invariant state (`hostEverFailed`, `driverLacking`) so the model never cheats.

type HostState = "running" | "failed" | "stopped";
type Verdict = "running" | "passed" | "failed";
type InFlight = "none" | "command" | "detached" | "report";

let host: HostState = "running";
let inFlight: InFlight = "none";
let driverLacking = false;
let adapterRecordedUnsupported = false;
let adapterRecordedFailure = false;
let hostEverFailed = false;
let attemptVerdict: Verdict = "running";
let settling = false;

export const startCommand = () => {
  if (host !== "running" || inFlight !== "none" || attemptVerdict !== "running" || settling) return;
  inFlight = "command";
};

export const finishCommandOk = () => {
  if (host !== "running" || inFlight !== "command") return;
  if (driverLacking) {
    adapterRecordedUnsupported = true;
  }
  inFlight = "none";
};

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

// Post-launch caller deadline expires -> OPERATION_TIMEOUT; host stays alive and command drains detached.
export const callerTimeout = () => {
  if (host !== "running" || inFlight !== "command" || attemptVerdict !== "running") return;
  inFlight = "detached";
};

export const finishDetachedCommand = () => {
  if (host !== "running" || inFlight !== "detached") return;
  if (driverLacking) {
    adapterRecordedUnsupported = true;
  }
  inFlight = "none";
};

export const asyncUnsupportedInApp = () => {
  if (host !== "running" || attemptVerdict !== "running") return;
  driverLacking = true;
};

// Host crashes, watchdog expires, or abort occurs at any time.
export const hostFailureOrWatchdog = () => {
  if (host !== "running" || attemptVerdict !== "running") return;
  host = "failed";
  hostEverFailed = true;
  inFlight = "none";
};

// Relaunch fails and stops the failed host, recording the failure at attempt scope first.
export const relaunchFailed = () => {
  if (host !== "running" || inFlight !== "none" || attemptVerdict !== "running" || settling) return;
  hostEverFailed = true;
  adapterRecordedFailure = true;
  host = "stopped";
};

// Test finishes and enters settleAttempt(). Note: only inspects adapter/live host state, NOT ghost `hostEverFailed`.
export const beginSettle = () => {
  if (attemptVerdict !== "running" || settling || inFlight === "command" || inFlight === "detached") return;
  settling = true;
  if (adapterRecordedUnsupported || adapterRecordedFailure || host === "failed") {
    attemptVerdict = "failed";
    host = "stopped";
    settling = false;
  } else if (host === "running") {
    inFlight = "report";
  } else {
    attemptVerdict = "passed";
    settling = false;
  }
};

export const finishSettleReport = () => {
  if (!settling) return;
  if (host === "running" && inFlight === "report") {
    if (driverLacking) {
      adapterRecordedUnsupported = true;
    }
    inFlight = "none";
  }
  if (adapterRecordedUnsupported || adapterRecordedFailure || host === "failed") {
    attemptVerdict = "failed";
  } else {
    attemptVerdict = "passed";
  }
  host = "stopped";
  settling = false;
};

// Invariant 1: Never settle as "passed" if driverLacking was ever true.
export const failClosedNeverPasses = () => {
  return !(attemptVerdict === "passed" && driverLacking);
};

// Invariant 2: Never settle as "passed" if host ever failed (crash, watchdog, or failed relaunch).
export const passedNeverHadHostFailure = () => {
  return !(attemptVerdict === "passed" && hostEverFailed);
};

// Invariant 3: Once host is failed or stopped, nothing stays in flight.
export const noStuckCommandAfterTermination = () => {
  return host === "running" || inFlight === "none";
};

// Invariant 4: Once verdict is final, settling is finished and host is not running.
export const settledImpliesStopped = () => {
  return attemptVerdict === "running" || (!settling && host !== "running" && inFlight === "none");
};
