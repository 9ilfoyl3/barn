import type { BarnBridge } from '../shared/models'

declare global {
  interface Window {
    barn: BarnBridge
    barnTest?: {
      classifyConnectorEvents(input: {
        query: string
        instruction: string
        events: Array<{
          id: string
          provider: string
          title: string
          text: string
          summary: string
          actor?: string
          mentionsMe: boolean
        }>
      }): Promise<Array<{
        id: string
        matches: boolean
        confidence: number
        category?: string
      }>>
    }
  }
}

export type RendererBridge = BarnBridge
