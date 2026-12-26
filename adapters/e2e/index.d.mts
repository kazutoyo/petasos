import type { Engine } from '@e2e-dev/core/engine'
import type { Network } from '../../src/network.mjs'

export interface PetasosOptions {
  /** `'ios'` on macOS and `'android'` elsewhere, unless set. */
  platform?: 'ios' | 'android'
  /** A bundle from `petasos build` or `petasos pack`. Without it, each run bundles the app first. */
  bundle?: string
  /** Lets Hermes optimize the bundle, which takes longer and makes long test runs a little faster. */
  optimize?: boolean
  /** The size of the screen in points and its pixels per point. */
  device?: { width: number, height: number, scale: number }
  /** Answers the app's requests. Unless set, `petasos/network.mts` does, or `'none'` if `bundle` is set. `'device'` sends them from this computer. */
  network?: Network
  /** The name that the app registered, if it registers more than one. */
  appKey?: string
  /** The host program, instead of the one that petasos finds itself. */
  tester?: string
  env?: Record<string, string>
}
export type { Network }
export function petasos(options?: PetasosOptions): Engine
