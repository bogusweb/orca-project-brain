// The Overview's part of the panel ↔ worker contract. Kept apart from the Projects panel's own
// protocol so the two can change without touching each other.
import type { OverviewSnapshot } from './overview.ts'

export type { OverviewSnapshot }

declare module 'orca' {
  // oxlint-disable-next-line typescript/consistent-type-definitions -- declaration merging needs an interface
  interface PluginRequests {
    /** The focused workspace's project, its workspaces grouped by state. `fresh` asks GitHub again. */
    'overview.get': { input: { fresh?: boolean }; output: OverviewSnapshot }
    /** Shows a workspace in Orca, as clicking it in the sidebar does. */
    'overview.open': { input: { workspaceId: string }; output: { opened: boolean } }
  }
  // oxlint-disable-next-line typescript/consistent-type-definitions -- declaration merging needs an interface
  interface PluginPanelEvents {
    /** Posted when an agent changes state or pull requests were read again. */
    'overview.changed': OverviewSnapshot
  }
}
