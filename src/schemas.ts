import { z } from 'zod'

export const INVOICE_STATUSES = ['draft', 'approved', 'rejected'] as const
export const invoiceStatusSchema = z.enum(INVOICE_STATUSES, {
  error: 'status は draft / approved / rejected のどれかにしてください',
})
export type InvoiceStatus = z.infer<typeof invoiceStatusSchema>

// 項目がないときは「必須」、型が違うときは「〜にしてください」と出し分ける
const typeError =
  (field: string, expected: string) =>
  (issue: { input?: unknown }): string =>
    issue.input === undefined ? `${field} は必須です` : `${field} は${expected}にしてください`

// 未知の項目は validation.ts で項目ごとのメッセージにするので、ここではそれ以外だけ指定する
const bodyObjectError = (issue: { code?: string }): string | undefined =>
  issue.code === 'unrecognized_keys' ? undefined : 'リクエストボディはオブジェクトにしてください'

const clientNameSchema = z
  .string({ error: typeError('clientName', '文字列') })
  .trim()
  .min(1, { error: 'clientName は空にできません' })
  .max(100, { error: 'clientName は 100 文字以内にしてください' })

const amountSchema = z
  .int({ error: typeError('amount', '整数') })
  .min(1, { error: 'amount は 1 以上にしてください' })
  .max(999_999_999, { error: 'amount は 999,999,999 以下にしてください' })

// POST /invoices
export const createInvoiceSchema = z.strictObject(
  {
    clientName: clientNameSchema,
    amount: amountSchema,
  },
  { error: bodyObjectError },
)

// PATCH /invoices/:id
export const updateInvoiceSchema = z
  .strictObject(
    {
      clientName: clientNameSchema.optional(),
      amount: amountSchema.optional(),
    },
    { error: bodyObjectError },
  )
  .refine((input) => input.clientName !== undefined || input.amount !== undefined, {
    error: 'clientName と amount の少なくとも 1 つを指定してください',
  })

// POST /invoices/:id/reject
export const rejectInvoiceSchema = z.strictObject(
  {
    reason: z
      .string({ error: typeError('reason', '文字列') })
      .trim()
      .min(1, { error: 'reason は空にできません' })
      .max(500, { error: 'reason は 500 文字以内にしてください' }),
  },
  { error: bodyObjectError },
)

// GET /invoices の query（query は未知の項目を無視する）
export const listInvoicesQuerySchema = z.object({
  status: invoiceStatusSchema.optional(),
})
