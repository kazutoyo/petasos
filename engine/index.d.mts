import type { Engine } from '@e2e-dev/core/engine'
import type { Network } from './network.mjs'

export interface PetasosOptions {
  /** The app's bundle after `petasos pack` or `petasos run`. */
  bundle: string
  platform: 'ios' | 'android'
  /** The size of the screen in points and its pixels per point. */
  device?: { width: number, height: number, scale: number }
  /** Answers the app's requests. `'device'`, the default, sends them from this computer. `'none'` fails all of them. */
  network?: Network
  /** The name that the app registered, if it registers more than one. */
  appKey?: string
  /** The host program, instead of the one that petasos finds itself. */
  tester?: string
  env?: Record<string, string>
}
export type { Network }
export function petasos(options: PetasosOptions): Engine
