export type ErrorCode =
  | 'INVALID_JSON'
  | 'VALIDATION_ERROR'
  | 'NOT_FOUND'
  | 'INVALID_STATUS_TRANSITION'
  | 'INTERNAL_ERROR'

export type ErrorStatus = 400 | 404 | 409 | 500

export type ErrorDetail = {
  field?: string
  message: string
}

export type ErrorBody = {
  error: {
    code: ErrorCode
    message: string
    details?: ErrorDetail[]
  }
}

// ハンドラーで throw すると、app.onError が仕様どおりの形式で返す
export class ApiError extends Error {
  constructor(
    readonly status: ErrorStatus,
    readonly code: ErrorCode,
    message: string,
    readonly details?: ErrorDetail[],
  ) {
    super(message)
    this.name = 'ApiError'
  }

  toBody(): ErrorBody {
    return {
      error: {
        code: this.code,
        message: this.message,
        ...(this.details ? { details: this.details } : {}),
      },
    }
  }
}
