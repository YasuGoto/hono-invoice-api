import { z } from 'zod'

// 承認イベントのメッセージ（docs/spec.md「7. 承認イベント」）。
// 送る側（approve）と受け取る側（consumer）で同じスキーマを使う。
// API の body とは違い、未知の項目は無視する（z.object）。あとから項目を足しても、古い consumer が壊れないようにするため。
export const invoiceApprovedMessageSchema = z.object({
  type: z.literal('invoice.approved'),
  eventId: z.string().min(1),
  invoiceId: z.string().startsWith('inv_'),
  clientName: z.string(),
  amount: z.int(),
  approvedAt: z.iso.datetime(),
})
export type InvoiceApprovedMessage = z.infer<typeof invoiceApprovedMessageSchema>

// 冪等性のキー。請求書は 1 回しか承認されない（approved は最終状態）ので、請求書の ID から決める。
// キューが振る message.id は送るたびに変わるので使わない。
export const invoiceApprovedEventId = (invoiceId: string): string => `invoice.approved:${invoiceId}`
