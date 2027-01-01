import type { EngineHandle } from '@e2e-dev/core/engine'
import type { Network, SocketMode } from '../../src/network.mjs'
import type { DeviceProfile } from '../../src/types.d.ts'

export interface PetasosOptions {
  /** `'ios'` on macOS and `'android'` elsewhere, unless set. */
  platform?: 'ios' | 'android'
  /** A bundle from `petasos build` or `petasos pack`. Without it, each run bundles the app first. */
  bundle?: string
  /** Lets Hermes optimize the bundle, which takes longer and makes long test runs a little faster. */
  optimize?: boolean
  /** Named device preset (e.g. `'iphone-17'`, `'iphone-se'`, `'pixel-9'`) or partial device profile overrides. */
  device?: string | Partial<DeviceProfile>
  /** Initial system appearance (`'light'` or `'dark'`). */
  colorScheme?: 'light' | 'dark'
  /** Fixed virtual clock as an ISO-8601 timestamp or epoch milliseconds. */
  clock?: string | number
  /** Bypass C++ host version/feature-flag mismatch refusal for investigation. */
  allowMismatch?: boolean
  /** Runtime modules to pack (e.g. `'core'`, `'all'`, `'expo,screens'`, `'-expo-ui'`). Defaults to auto-detection from `package.json`. */
  modules?: string
  /** Answers the app's requests. Unless set, `petasos/network.mts` does, or `'none'` if `bundle` is set. `'device'` sends them from this computer. */
  network?: Network
  /** Independent of HTTP. Use 'device' for a real test server, or a handler for offline pushes. */
  websocket?: SocketMode
  /** The name that the app registered, if it registers more than one. */
  appKey?: string
  /** Initial props passed to the root component on launch (`AppRegistry.runApplication`). */
  initialProps?: Record<string, unknown>
  /** The host program, instead of the one that petasos finds itself. */
  tester?: string
  env?: Record<string, string>
  /** Optional cap on virtual milliseconds one polling observation advances after an idle gap. Must be finite and at least 500. By default polling keeps up with the full gap. */
  maxPollAdvanceMs?: number
  /** Continue scrolling after coordinate swipes. Defaults to true. */
  coordinateSwipeMomentum?: boolean
  /** Virtual milliseconds between video captures. A positive multiple of 16, default 32. */
  videoFrameIntervalMs?: number
  /** Advance virtual time before capturing an artifact, e.g. to finish press feedback. Defaults to zero. */
  screenshotDelayMs?: number
}
export type { DeviceProfile, Network, SocketMode }

export type PermissionName = 'camera' | 'microphone' | 'photos' | 'contacts' | 'notifications' | 'calendar' | 'location' | 'reminders' | 'motion' | 'siri' | 'media-library' | 'tracking'
/** The part of the `device` of `@e2e-dev/mobile` that works in petasos. */
export interface Device {
  /** Brings the app to the front. `relaunch` or `permissions` starts it again and keeps its storage. */
  openApp(app: string, options?: { relaunch?: boolean, permissions?: Partial<Record<PermissionName, 'grant' | 'deny' | 'reset'>> | 'all' }): Promise<void>
  /** Answers the permission dialog that is open. */
  alert(action: 'accept' | 'dismiss'): Promise<void>
}
export function petasos(options?: PetasosOptions): EngineHandle<{ device: Device }, 'ios' | 'android', 'attempt'>
