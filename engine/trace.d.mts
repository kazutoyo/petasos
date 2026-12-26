/**
 * Wraps any e2e engine so that it saves what is on screen after each action, once the screen has come to rest.
 * Run the same tests on two traced targets and compare the results with `compare.mjs`.
 */
export function traced<T extends object>(engine: T): T
