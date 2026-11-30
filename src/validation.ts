import type { Context } from 'hono'
import type { z } from 'zod'
import { ApiError, type ErrorDetail } from './errors'

// body を JSON として読む。読めなければ 400 INVALID_JSON
export async function readJsonBody(c: Context): Promise<unknown> {
  try {
    return await c.req.json()
  } catch {
    throw new ApiError(400, 'INVALID_JSON', 'リクエストボディが JSON ではありません')
  }
}

// スキーマで検証し、失敗したらすべてのエラーを details にまとめて 400 VALIDATION_ERROR
export function validate<T extends z.ZodType>(schema: T, input: unknown): z.output<T> {
  const result = schema.safeParse(input)
  if (!result.success) {
    throw new ApiError(400, 'VALIDATION_ERROR', '入力内容に誤りがあります', toDetails(result.error))
  }
  return result.data
}

function toDetails(error: z.ZodError): ErrorDetail[] {
  return error.issues.flatMap((issue): ErrorDetail[] => {
    const path = issue.path.map(String)
    if (issue.code === 'unrecognized_keys') {
      return issue.keys.map((key) => ({
        field: [...path, key].join('.'),
        message: `${key} は指定できない項目です`,
      }))
    }
    return path.length > 0
      ? [{ field: path.join('.'), message: issue.message }]
      : [{ message: issue.message }]
  })
}
