import type { Network, SocketMode } from '../../src/network-types.d.mts'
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
  /** App-level link base (for relative `navigate('/path')` on e2e 0.27+) and default permissions. */
  app?: {
    linkBase?: string
    permissions?: Partial<Record<PermissionName, 'grant' | 'deny' | 'reset'>> | 'all'
  }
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

type E2eEngineModule = typeof import('@e2e-dev/core/engine')
type PetasosV1Return<H> = Omit<H, 'platform' | 'isolation' | 'e2e.engine.fixtures.v1'> & {
  readonly platform: 'ios' | 'android'
  readonly isolation: 'attempt'
  readonly 'e2e.engine.fixtures.v1'?: { device: Device }
}

type PetasosV2Engine = {
  readonly name: 'petasos'
  readonly version: string
  readonly platform: 'ios' | 'android'
  appIdentity(options: { readonly projectRoot: string }): string
  provision(options: { readonly projectRoot: string, readonly signal: AbortSignal }): Promise<{}>
  start(options: { readonly projectRoot: string }): Promise<{
    launch(options: {
      readonly signal: AbortSignal
      readonly onEvent?: (event: any) => void
    }): Promise<{
      readonly logs: true
      observe(options: any, call: any): Promise<any>
      locate(expression: any, call: any): Promise<readonly any[]>
      measureViewportIntersection(ref: any, call: any): Promise<{ readonly intersects: boolean }>
      readonly actions: { readonly kinds: readonly ('press' | 'tap' | 'doubleTap' | 'longPress' | 'focus' | 'blur' | 'clear' | 'scrollIntoView' | 'fill' | 'swipe')[] }
      perform(ref: any, action: any, call: any): Promise<void>
      readonly pointerActions: { readonly kinds: readonly ('tap' | 'swipe' | 'swipeTo')[] }
      performAt(point: any, action: any, call: any): Promise<void>
      readonly keyboard: {
        type(options: any, call: any): Promise<void>
        press(options: any, call: any): Promise<void>
        dismiss(call: any): Promise<void>
      }
      navigate(options: any, call: any): Promise<void>
      back(call: any): Promise<void>
      openApp(options: unknown, call: any): Promise<void>
      closeApp(call: any): Promise<void>
      reset(call: any): Promise<void>
      flush(call: any): Promise<void>
      readonly artifacts: {
        screenshot(options: any, call: any): Promise<Blob>
        startVideo(call: any): Promise<void>
        stopVideo(call: any): Promise<readonly { readonly data: Blob, readonly startedAt: string }[]>
      }
      extend(step: any, screen: any): { readonly context: { readonly device: Device } }
      dispose(options: { readonly signal: AbortSignal }): Promise<void>
    }>
    dispose(options: { readonly signal: AbortSignal }): Promise<void>
  }>
}

type PetasosEngine = 'ENGINE_SPI_VERSION' extends keyof E2eEngineModule
  ? E2eEngineModule extends { defineEngine: (...args: any[]) => infer H }
    ? PetasosV1Return<H>
    : never
  : PetasosV2Engine

export function petasos(options?: PetasosOptions): PetasosEngine
