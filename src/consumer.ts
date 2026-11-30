import type { Env } from './env'
import { invoiceApprovedMessageSchema, type InvoiceApprovedMessage } from './messages'

// docs/spec.md「7. 承認イベント」の consumer。キューの名前は wrangler.jsonc の queues.consumers と合わせる
const EVENTS_QUEUE = 'invoice-events'
const DEAD_LETTER_QUEUE = 'invoice-events-dlq'

// Worker の queue ハンドラー。どのキューのバッチかで処理を分ける
export async function handleQueue(batch: MessageBatch<unknown>, env: Env): Promise<void> {
  switch (batch.queue) {
    case EVENTS_QUEUE:
      // 1 件ずつ順に処理し、メッセージごとに ack / retry する
      for (const message of batch.messages) {
        await handleInvoiceEvent(message, env)
      }
      return
    case DEAD_LETTER_QUEUE:
      for (const message of batch.messages) {
        handleDeadLetter(message)
      }
      return
    default:
      throw new Error(`想定していないキューです: ${batch.queue}`)
  }
}

// invoice-events のメッセージを 1 件処理する。
// 処理の前に eventId を processed_events に登録し、登録できたときだけ処理する（冪等）。
// 失敗したら retry() する。max_retries を超えると、Queues が DLQ に移す。
async function handleInvoiceEvent(message: Message<unknown>, env: Env): Promise<void> {
  const context = { messageId: message.id, attempts: message.attempts }

  const parsed = invoiceApprovedMessageSchema.safeParse(message.body)
  if (!parsed.success) {
    console.error(`[${EVENTS_QUEUE}] メッセージの形が正しくないので再試行します`, {
      ...context,
      issues: parsed.error.issues,
    })
    message.retry()
    return
  }
  const event = parsed.data

  let claimed = false
  try {
    claimed = await claimEvent(env.DB, event.eventId)
    if (!claimed) {
      console.log(`[${EVENTS_QUEUE}] 処理済みなのでスキップします`, { ...context, eventId: event.eventId })
      message.ack()
      return
    }
    processInvoiceApproved(event, env)
    message.ack()
  } catch (err) {
    // 登録を消してから再試行する。消さないと、再試行のときに「処理済み」とみなされて飛ばされる
    if (claimed) {
      await releaseEvent(env.DB, event.eventId).catch((releaseErr) => {
        console.error(`[${EVENTS_QUEUE}] 登録を消せませんでした。再試行はスキップされます`, {
          ...context,
          eventId: event.eventId,
          error: String(releaseErr),
        })
      })
    }
    console.error(`[${EVENTS_QUEUE}] 処理に失敗したので再試行します`, {
      ...context,
      eventId: event.eventId,
      error: String(err),
    })
    message.retry()
  }
}

// 承認イベントの処理本体。今はログを出すだけ
function processInvoiceApproved(event: InvoiceApprovedMessage, env: Env): void {
  // ローカル確認用: わざと失敗させて、再試行と DLQ への移動を確かめる
  if (env.SIMULATE_CONSUMER_FAILURE === 'true') {
    throw new Error('SIMULATE_CONSUMER_FAILURE によりわざと失敗させました')
  }
  console.log(`[${EVENTS_QUEUE}] 承認イベントを処理しました`, {
    eventId: event.eventId,
    invoiceId: event.invoiceId,
    clientName: event.clientName,
    amount: event.amount,
    approvedAt: event.approvedAt,
  })
}

// DLQ に移ったメッセージ。エラーとしてログを出し、ack する
function handleDeadLetter(message: Message<unknown>): void {
  console.error(`[${DEAD_LETTER_QUEUE}] 処理できなかったメッセージです`, {
    messageId: message.id,
    attempts: message.attempts,
    body: message.body,
  })
  message.ack()
}

// eventId を処理済みとして登録する。登録できたら true、もう登録されていたら false。
// 確認と登録を 1 回の SQL で行うので、同じメッセージが同時に届いても true になるのは 1 回だけ
async function claimEvent(db: D1Database, eventId: string): Promise<boolean> {
  const row = await db
    .prepare(
      `INSERT INTO processed_events (event_id, processed_at) VALUES (?, ?)
       ON CONFLICT(event_id) DO NOTHING
       RETURNING event_id`,
    )
    .bind(eventId, new Date().toISOString())
    .first()
  return row !== null
}

// 処理に失敗したときに、登録を消す
async function releaseEvent(db: D1Database, eventId: string): Promise<void> {
  await db.prepare('DELETE FROM processed_events WHERE event_id = ?').bind(eventId).run()
}
