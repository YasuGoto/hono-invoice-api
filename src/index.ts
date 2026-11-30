import { Hono } from 'hono'
import { handleQueue } from './consumer'
import type { Env } from './env'
import { ApiError } from './errors'
import { invoiceApprovedEventId, invoiceApprovedMessageSchema } from './messages'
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

// D1 の invoices テーブルの行（migrations/0001_create_invoices.sql）
type InvoiceRow = {
  id: string
  client_name: string
  amount: number
  status: InvoiceStatus
  rejection_reason: string | null
  created_at: string
  updated_at: string
  decided_at: string | null
}

const toInvoice = (row: InvoiceRow): Invoice => ({
  id: row.id,
  clientName: row.client_name,
  amount: row.amount,
  status: row.status,
  rejectionReason: row.rejection_reason,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
  decidedAt: row.decided_at,
})

const newInvoiceId = () => `inv_${crypto.randomUUID()}`

const findInvoice = async (db: D1Database, id: string): Promise<Invoice> => {
  const row = await db.prepare('SELECT * FROM invoices WHERE id = ?').bind(id).first<InvoiceRow>()
  if (!row) {
    throw new ApiError(404, 'NOT_FOUND', '指定された請求書が見つかりません')
  }
  return toInvoice(row)
}

// 請求書が今の状態では操作できないときの 409 INVALID_STATUS_TRANSITION
const statusConflict = (invoice: Invoice, action: string): ApiError =>
  new ApiError(
    409,
    'INVALID_STATUS_TRANSITION',
    `現在のステータス（${invoice.status}）では${action}できません`,
    [{ field: 'status', message: `現在のステータスは ${invoice.status} です` }],
  )

// status が expected のときだけ set の内容で更新し、更新後の請求書を返す。
// 状態の確認と更新を 1 つの UPDATE で行うので、同時に来たリクエストで二重に承認されることはない。
// 更新できなかったときは読み直して、請求書がなければ 404、状態が違えば 409 を返す。
const updateWhenStatus = async (
  db: D1Database,
  id: string,
  expected: InvoiceStatus,
  action: string,
  set: string,
  values: unknown[],
): Promise<Invoice> => {
  const row = await db
    .prepare(`UPDATE invoices SET ${set} WHERE id = ? AND status = ? RETURNING *`)
    .bind(...values, id, expected)
    .first<InvoiceRow>()
  if (row) return toInvoice(row)
  throw statusConflict(await findInvoice(db, id), action)
}

// 承認イベントをキュー invoice-events に送る（docs/spec.md「7. 承認イベント」）。
// 承認はもう確定しているので、ここで失敗しても例外は投げず、ログを出すだけにする（そのメッセージは失われる）。
const sendInvoiceApproved = async (env: Env, invoice: Invoice): Promise<void> => {
  const eventId = invoiceApprovedEventId(invoice.id)
  try {
    const message = invoiceApprovedMessageSchema.parse({
      type: 'invoice.approved',
      eventId,
      invoiceId: invoice.id,
      clientName: invoice.clientName,
      amount: invoice.amount,
      approvedAt: invoice.decidedAt,
    })
    // ローカル確認用: 同じメッセージを 2 回送り、consumer の冪等性を確かめる
    const times = env.SIMULATE_DUPLICATE_SEND === 'true' ? 2 : 1
    for (let i = 0; i < times; i++) {
      await env.INVOICE_EVENTS.send(message, { contentType: 'json' })
    }
  } catch (err) {
    console.error('承認イベントを送れませんでした', { eventId, err })
  }
}

const app = new Hono<{ Bindings: Env }>()

app.get('/', (c) => {
  return c.text('Hello Hono!')
})

app.get('/invoices', async (c) => {
  const { status } = validate(listInvoicesQuerySchema, c.req.query())
  // 作成日の新しい順。作成日時が同じときは後から登録したほうを先にする
  const statement = status
    ? c.env.DB.prepare(
        'SELECT * FROM invoices WHERE status = ? ORDER BY created_at DESC, rowid DESC',
      ).bind(status)
    : c.env.DB.prepare('SELECT * FROM invoices ORDER BY created_at DESC, rowid DESC')
  const { results } = await statement.all<InvoiceRow>()
  return c.json({ items: results.map(toInvoice) })
})

app.get('/invoices/:id', async (c) => {
  return c.json(await findInvoice(c.env.DB, c.req.param('id')))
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
  await c.env.DB.prepare(
    `INSERT INTO invoices
       (id, client_name, amount, status, rejection_reason, created_at, updated_at, decided_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      invoice.id,
      invoice.clientName,
      invoice.amount,
      invoice.status,
      invoice.rejectionReason,
      invoice.createdAt,
      invoice.updatedAt,
      invoice.decidedAt,
    )
    .run()

  return c.json(invoice, 201)
})

// draft のときだけ編集できる。指定されなかった項目は今の値のまま
app.patch('/invoices/:id', async (c) => {
  const id = c.req.param('id')
  await findInvoice(c.env.DB, id)
  const input = validate(updateInvoiceSchema, await readJsonBody(c))

  const invoice = await updateWhenStatus(
    c.env.DB,
    id,
    'draft',
    '編集',
    'client_name = COALESCE(?, client_name), amount = COALESCE(?, amount), updated_at = ?',
    [input.clientName ?? null, input.amount ?? null, new Date().toISOString()],
  )
  return c.json(invoice)
})

// draft → approved（approved は最終状態で、戻せない）
app.post('/invoices/:id/approve', async (c) => {
  const now = new Date().toISOString()
  const invoice = await updateWhenStatus(
    c.env.DB,
    c.req.param('id'),
    'draft',
    '承認',
    "status = 'approved', decided_at = ?, updated_at = ?",
    [now, now],
  )
  await sendInvoiceApproved(c.env, invoice)
  return c.json(invoice)
})

// draft → rejected（理由は必須）
app.post('/invoices/:id/reject', async (c) => {
  const id = c.req.param('id')
  await findInvoice(c.env.DB, id)
  const input = validate(rejectInvoiceSchema, await readJsonBody(c))

  const now = new Date().toISOString()
  const invoice = await updateWhenStatus(
    c.env.DB,
    id,
    'draft',
    '却下',
    "status = 'rejected', rejection_reason = ?, decided_at = ?, updated_at = ?",
    [input.reason, now, now],
  )
  return c.json(invoice)
})

// rejected → draft（却下理由と判断日時は消す）
app.post('/invoices/:id/reopen', async (c) => {
  const invoice = await updateWhenStatus(
    c.env.DB,
    c.req.param('id'),
    'rejected',
    '差し戻し',
    "status = 'draft', rejection_reason = NULL, decided_at = NULL, updated_at = ?",
    [new Date().toISOString()],
  )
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

// HTTP は Hono アプリ、キューのメッセージは consumer が受け取る
export default {
  fetch: app.fetch,
  queue: handleQueue,
} satisfies ExportedHandler<Env>
