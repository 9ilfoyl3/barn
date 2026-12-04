import type {
  ConnectorIdentity,
  ConnectorInstance,
  ConnectorMention,
  ConnectorSource,
  ConnectorSourceConfig,
} from '../../shared/models'
import type { ConnectorSourceEventInput } from '../sources/connector-source-store'

/** One normalized event collected by a connector's event source. */
export interface CollectedConnectorEvent extends ConnectorSourceEventInput {
  provider: ConnectorSourceConfig['kind']
  text: string
  actor?: string
  mentions: ConnectorMention[]
  mentionsMe: boolean
  taskTitle: string
  taskPrompt: string
}

export interface ConnectorEventSourceContext {
  source: ConnectorSource
  connector: ConnectorInstance
  cursor?: string
  read(capability: string, args: Record<string, unknown>): Promise<unknown>
  identity(): Promise<ConnectorIdentity | undefined>
}

/**
 * A connector-owned event collection strategy. The source service owns the
 * cross-provider baseline, cursor, dedupe, matching and Task lifecycle; the
 * adapter owns only how its provider is read and normalized.
 */
export interface ConnectorEventSource {
  readonly kind: ConnectorSourceConfig['kind']
  collect(context: ConnectorEventSourceContext): Promise<CollectedConnectorEvent[]>
  /** The cursor used by the provider's next read. */
  cursorFor(events: readonly CollectedConnectorEvent[], previous: string | undefined): string | undefined
}
