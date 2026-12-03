export type OfficeErrorCode =
  | 'binary_missing'
  | 'unsupported_format'
  | 'file_too_large'
  | 'file_locked'
  | 'invalid_document'
  | 'validation_failed'
  | 'timeout'
  | 'aborted'
  | 'render_unavailable'

export class OfficeError extends Error {
  constructor(
    readonly code: OfficeErrorCode,
    message: string,
    readonly cause?: unknown,
  ) {
    super(message)
    this.name = 'OfficeError'
  }
}
