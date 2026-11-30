import { Hono } from 'hono'
import { ApiError } from './errors'
import {
  createInvoiceSchema,
  listInvoicesQuerySchema,
  rejectInvoiceSchema,
  updateInvoiceSchema,
  type InvoiceStatus,
} from './schemas'
import { readJsonBody, validate } from './validation'

type Invoice = {
  id: string
  clientName: string
  amount: number
  status: InvoiceStatus
  rejectionReason: string | null
  createdAt: string
  updatedAt: string
  decidedAt: string | null
}

// メモリ上の保存先（Worker のインスタンスごとに別々で、再起動すると消える）
const invoices: Invoice[] = []

const newInvoiceId = () => `inv_${crypto.randomUUID()}`

const findInvoice = (id: string): Invoice => {
  const invoice = invoices.find((invoice) => invoice.id === id)
  if (!invoice) {
    throw new ApiError(404, 'NOT_FOUND', '指定された請求書が見つかりません')
  }
  return invoice
}

// 請求書が expected の状態でなければ 409 INVALID_STATUS_TRANSITION
const assertStatus = (invoice: Invoice, expected: InvoiceStatus, action: string): void => {
  if (invoice.status !== expected) {
    throw new ApiError(
      409,
      'INVALID_STATUS_TRANSITION',
      `現在のステータス（${invoice.status}）では${action}できません`,
      [{ field: 'status', message: `現在のステータスは ${invoice.status} です` }],
    )
  }
}

const app = new Hono()

app.get('/', (c) => {
  return c.text('Hello Hono!')
})

app.get('/invoices', (c) => {
  const { status } = validate(listInvoicesQuerySchema, c.req.query())
  // 追加した順に並んでいるので、逆順にすると作成日の新しい順になる
  const items = invoices.filter((invoice) => !status || invoice.status === status).reverse()
  return c.json({ items })
})

app.get('/invoices/:id', (c) => {
  return c.json(findInvoice(c.req.param('id')))
})

app.post('/invoices', async (c) => {
  const input = validate(createInvoiceSchema, await readJsonBody(c))

  const now = new Date().toISOString()
  const invoice: Invoice = {
    id: newInvoiceId(),
    clientName: input.clientName,
    amount: input.amount,
    status: 'draft',
    rejectionReason: null,
    createdAt: now,
    updatedAt: now,
    decidedAt: null,
  }
  invoices.push(invoice)

  return c.json(invoice, 201)
})

app.patch('/invoices/:id', async (c) => {
  const invoice = findInvoice(c.req.param('id'))
  const input = validate(updateInvoiceSchema, await readJsonBody(c))
  assertStatus(invoice, 'draft', '編集')

  if (input.clientName !== undefined) invoice.clientName = input.clientName
  if (input.amount !== undefined) invoice.amount = input.amount
  invoice.updatedAt = new Date().toISOString()

  return c.json(invoice)
})

// draft → approved（approved は最終状態で、戻せない）
app.post('/invoices/:id/approve', (c) => {
  const invoice = findInvoice(c.req.param('id'))
  assertStatus(invoice, 'draft', '承認')

  const now = new Date().toISOString()
  invoice.status = 'approved'
  invoice.decidedAt = now
  invoice.updatedAt = now

  return c.json(invoice)
})

// draft → rejected（理由は必須）
app.post('/invoices/:id/reject', async (c) => {
  const invoice = findInvoice(c.req.param('id'))
  const input = validate(rejectInvoiceSchema, await readJsonBody(c))
  assertStatus(invoice, 'draft', '却下')

  const now = new Date().toISOString()
  invoice.status = 'rejected'
  invoice.rejectionReason = input.reason
  invoice.decidedAt = now
  invoice.updatedAt = now

  return c.json(invoice)
})

// rejected → draft（却下理由と判断日時は消す）
app.post('/invoices/:id/reopen', (c) => {
  const invoice = findInvoice(c.req.param('id'))
  assertStatus(invoice, 'rejected', '差し戻し')

  invoice.status = 'draft'
  invoice.rejectionReason = null
  invoice.decidedAt = null
  invoice.updatedAt = new Date().toISOString()

  return c.json(invoice)
})

app.notFound((c) => {
  return c.json(new ApiError(404, 'NOT_FOUND', '指定されたリソースが見つかりません').toBody(), 404)
})

app.onError((err, c) => {
  if (err instanceof ApiError) {
    return c.json(err.toBody(), err.status)
  }
  console.error(err)
  return c.json(
    new ApiError(500, 'INTERNAL_ERROR', 'サーバーで予期しないエラーが発生しました').toBody(),
    500,
  )
})

export default app
