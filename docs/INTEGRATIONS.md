# Integrations

Every external service sits behind an interface with a working development
implementation, so the platform runs fully without contracts or credentials, and
connecting a real provider never touches business logic.

| Area | Interface | Included implementations | Selected by |
| --- | --- | --- | --- |
| Payments | `PaymentProvider` (`apps/api/src/modules/payments/providers`) | `manual` (Kaspi invoice, cash, card at the desk, bank transfer), `mock_online` (test checkout, dev only), `kaspi` (skeleton) | Payment method's `provider` (Admin → Settings → Payment methods) |
| Messaging | `ChannelProvider` (`apps/api/src/modules/messaging`) | `web-push` (VAPID), `telegram_bot`, `mobizon` (SMS), `console` for WhatsApp / email | `NOTIFY_SMS_PROVIDER`, `NOTIFY_WHATSAPP_PROVIDER`, `NOTIFY_TELEGRAM_PROVIDER`, `NOTIFY_EMAIL_PROVIDER` |
| File storage | `StorageProvider` (`apps/api/src/modules/files/storage.ts`) | `LocalDiskStorage` | `STORAGE_LOCAL_DIR` (an S3 adapter adds a `STORAGE_DRIVER` option) |
| Data migration | CSV/XLSX importers (`apps/api/src/modules/data-transfer`) | Clients, Altegio clients / visits / payments | Admin → Import & export |

Admin → Settings → Notifications shows which channel providers are configured (secrets are never displayed).

## Payments

### Current Kaspi workflow (manual, works today)

1. Staff create a **payment request** for the client (Admin → client → Payment request, or Admin → Payments), or the client chooses "Kaspi invoice" when buying in the app.
2. The client receives a notification with the instructions; the admin sends the Kaspi invoice from the Kaspi business app as usual.
3. When Kaspi shows it paid, staff press **Confirm payment** and enter the Kaspi reference. The membership activates immediately; the client gets a confirmation.
4. Unpaid requests stay visible on the dashboard ("pending payments") and can be cancelled.

### Connecting automatic Kaspi Pay (or another acquirer)

`KaspiPaymentProvider` is the integration point:

1. Set `KASPI_MERCHANT_ID`, `KASPI_API_KEY` and `PAYMENT_WEBHOOK_SECRET`.
2. Implement `initiate()` — create the invoice/payment link with the provider and return `checkoutUrl` and `providerPaymentId`.
3. Implement `parseWebhook()` — verify the signature, then return `{ providerPaymentId, status: 'PAID' | 'FAILED', amount }`. The provider calls `POST /api/payments/webhooks/kaspi`.
4. Optionally implement `refund()`.
5. In Admin → Settings → Payment methods, switch the KASPI method's provider to `kaspi` and allow it in the app.

Confirmation through a webhook is idempotent (a repeated callback for a paid payment is ignored) and runs the same activation code as a manual confirmation. Other providers (bank acquiring, Halyk, Freedom Pay…) follow the same steps with their own provider class registered in `PaymentProviderRegistry`.

The `mock_online` provider redirects to `/payments/:id/checkout` where "Pay" simulates the provider callback. It is refused at startup when `NODE_ENV` is production/staging.

## Notifications and messaging

The notification engine renders a **template** (Admin → Notifications; `{{placeholders}}`,
up to two buttons), stores an in-app notification, and creates one **delivery** per
channel. Deliveries are sent by the dispatcher every minute with retries and are visible in
the delivery log. Rules:

- Transactional messages are always sent; reminders respect the client's preference; marketing respects marketing consent and the channel toggles in the client's profile.
- **SMS is a fallback**: used only when the client has no push-enabled device (saves money).
- Expired push subscriptions reported by the push service are removed automatically.

### Languages

Members pick English, Russian or Kazakh in the app; the choice is saved on their account.

- Notifications are written in each recipient's language. Built-in templates carry Russian and
  Kazakh texts (`apps/api/src/modules/notifications/template-translations.ts`), and dates, amounts
  and "tomorrow"-style words follow the language too.
- Once an admin edits a template's text in **Admin → Notifications**, the edited text goes to
  everyone as written. Broadcasts are also sent as written.
- API error messages follow the app's `Accept-Language` header; the sign-in SMS follows the
  language of the screen it was requested from, and the bot follows the member's Telegram language.

### Web Push (included)

1. Generate VAPID keys: `npx web-push generate-vapid-keys`.
2. Set `PUSH_VAPID_PUBLIC_KEY`, `PUSH_VAPID_PRIVATE_KEY`, `PUSH_VAPID_SUBJECT` (a `mailto:` or `https:` contact).
3. Clients enable notifications in the app (Profile → Notifications). On iPhone, web push works when Talk Club is added to the Home Screen (iOS 16.4+); the app explains this to iOS users.

The service worker (`apps/web/public/sw.js`) shows the notification and opens the linked page on tap.

### Sign-in codes in Telegram (included)

Members can get their sign-in and password-reset codes from the Talk Club bot instead of SMS —
free and instant, and it works before an SMS sender name is approved.

1. Create the bot with @BotFather (`/newbot`) and keep the token out of chats and git.
2. Set `TELEGRAM_BOT_TOKEN`, `TELEGRAM_BOT_USERNAME` (without `@`) and `TELEGRAM_WEBHOOK_SECRET`
   (24+ random characters). With `APP_URL` on `https://` the API registers the webhook
   `APP_URL/api/telegram/webhook` on start; Telegram signs every call with the secret.
3. In the app the member enters their phone and taps **Get code in Telegram**. The first time,
   the app asks them to open the bot, tap **Start** and **Share my phone number**. The bot accepts
   only the member's *own* contact (Telegram ties it to their account), which proves they hold the
   number; the link is stored in `telegram_links`.
4. `GET /api/auth/otp/channels` tells the apps which channels are available. In production SMS
   counts as available only when a real SMS provider is configured, so until then codes go to
   Telegram only.

The bot answers in Russian, Kazakh or English, following the member's Telegram language.

### Notifications in Telegram (included)

Once a member's phone is linked to the bot, the same bot also delivers their notifications:
booking confirmations, reminders, waitlist places, membership warnings and so on.

- With `TELEGRAM_BOT_TOKEN` set, `NOTIFY_TELEGRAM_PROVIDER` defaults to `telegram_bot`. Set it to
  `console` to keep messages in the log while testing.
- Default templates that go to push also go to Telegram; admins can change channels per template
  in **Admin → Notifications**, and per broadcast.
- A member gets Telegram messages only when their phone is linked and the Telegram switch in
  **Profile → Notifications** is on (on by default). The page shows whether Telegram is connected
  and a **Connect Telegram** button that opens the bot.
- SMS is a paid fallback: a template that includes SMS sends it only when neither push nor Telegram
  reaches the person.
- If a member blocks the bot, delivery fails after 3 attempts and shows in the delivery log.

### SMS through Mobizon (included)

Sign-in codes and SMS notifications go through [Mobizon](https://mobizon.kz).

1. Create a Mobizon account on the business's legal details, top up the balance and copy the API
   key (panel → Settings → API). Keep it out of chats and git: it goes only into `.env` on the server.
2. Set `MOBIZON_API_KEY`. `NOTIFY_SMS_PROVIDER` then defaults to `mobizon`.
3. Optional: request a sender name (for example `TalkClub`) in Mobizon and, once approved, set
   `MOBIZON_FROM`. Until then Mobizon sends from its default sender.
4. If Mobizon refuses a sign-in SMS (no balance, invalid number), the app shows "We could not send
   the SMS" and suggests Telegram; the unsent code is dropped so the member can retry at once.
   Notification SMS that fail are recorded in the delivery log.

Codes go only to `+7` numbers and are capped by `AUTH_SMS_DAILY_LIMIT` (see `docs/SECURITY.md`).
Set a low-balance alert in the Mobizon panel.

### Adding WhatsApp, Telegram, SMS or email

1. Create a class implementing `ChannelProvider`:

   ```ts
   export class WhatsAppCloudProvider implements ChannelProvider {
     readonly channel = 'WHATSAPP';
     readonly name = 'whatsapp_cloud';
     constructor(private readonly token: string, private readonly phoneNumberId: string) {}
     isConfigured() { return !!this.token; }
     async send(message: OutboundMessage): Promise<ChannelSendResult> {
       // call the provider API with message.to.phone, message.title, message.body, message.url
       return { status: 'SENT', provider: this.name, providerMessageId: '…' };
     }
   }
   ```

2. Register it in `ChannelRegistry.create()` under a name, e.g. `whatsapp_cloud`.
3. Set `NOTIFY_WHATSAPP_PROVIDER=whatsapp_cloud` and the provider's credentials (`WHATSAPP_API_KEY`, SMTP settings…).
4. Enable the channel on the templates that should use it (Admin → Notifications).

Suggested providers for Kazakhstan: WhatsApp Business Cloud API (or a BSP such as Wazzup/Twilio), a Telegram bot, an SMS gateway such as Mobizon or SMSC.kz, and any SMTP/transactional email service.

Until a provider is configured, the `console` provider logs messages and records them in an
in-memory outbox (`GET /api/admin/notifications/outbox`, development aid), so the flows can
be tested end to end.

## File storage

Profile photos, teacher photos, marketing images and documents are uploaded through
`POST /api/files?purpose=avatar|teacher|marketing|document` (type sniffing, size limits) and
served from `/api/files/:id`. `LocalDiskStorage` writes under `STORAGE_LOCAL_DIR` — mount it as
a persistent volume in production. For object storage (S3, Cloudflare R2, Yandex Object
Storage, MinIO), implement the three-method `StorageProvider` (`put`, `get`, `delete`) with the
S3 SDK, add a `STORAGE_DRIVER` value for it in `src/config/app-config.ts`, and construct it in
the files module instead of `LocalDiskStorage` when that driver is selected.

## Importing from Altegio (and spreadsheets)

Admin → Import & export → Import accepts CSV (UTF-8 or Windows-1251; comma, semicolon or tab), XLSX or XLS.
Import in this order, with a preview (dry run) before each step:

| Kind | What it creates |
| --- | --- |
| Clients (CSV/XLSX) | Client profiles — matched by phone (then email), so re-importing updates instead of duplicating |
| Altegio — clients | Client profiles plus a note with their Altegio visit count and spend |
| Altegio — memberships | Memberships that are still valid and have visits left, with the same balance and expiry date |
| Altegio — visits and upcoming bookings | Past records become history (sessions, bookings, attendance; memberships untouched). Upcoming records become real bookings |
| Altegio — payments | Historical payment records |

Column names are matched flexibly in English or Russian (e.g. `Phone` / `Телефон`,
`First name` / `Имя`, `Дата визита`, `Сотрудник`, `Сумма`, `Способ оплаты`). Dates in
`yyyy-MM-dd`, `dd.MM.yyyy` (optionally with time) are understood. Always run a **dry run**
first: it reports created / updated / skipped rows and errors without saving.

The header may be preceded by a title or a period. The preview lists the columns that were read
and those that were ignored; a file without a required column is refused with the list of its
columns. The aliases are in `data-transfer.service.ts` (`A`), value formats in `import-parsing.ts`.

**Clients.** Matched by phone; by email only when one of the two has no phone, because families share
an email. Foreign numbers without a "+" are understood.

**Memberships.** The Altegio report (Loyalty → Memberships → Excel) has a line per write-off and no
expiry date, so the import screen asks for it: a number of days from the first visit, i.e. the earliest write-off (35 by default; without write-offs the period starts with the first session here; plus a date for older
memberships that are still active in Altegio) or one date for all. A file with its own expiry column
does not need it. Matched by the Altegio number (`memberships.external_ref`). Importing a newer file
updates the balance and expiry date as long as the membership has not been used here; after that it
is left alone and reported. A membership used up in Altegio since then is set to zero. Expired, used-up and refunded memberships are counted but not
transferred; frozen ones and unreadable balances are reported for manual entry. The type is matched
to a plan by name; otherwise a hidden plan valid for every session is created. No notification is
sent and no payment is recorded. Sales reports use the original sale date.

**Upcoming bookings.** They join the planned session at the same time with the same teacher, or
create one. Altegio deducts a visit on arrival while Talk Club holds it from booking, so the import
takes one visit from the client's membership; without a suitable membership the booking is
complimentary and counted in the notes. "Confirmed" in Altegio is kept.

**Session length** comes from the duration column, otherwise from Settings; a session never runs into
the same teacher's next one. An upcoming session that collides with the schedule here is reported.

Teachers are matched by full name (or by a first name only one teacher has). Create the teachers and
the schedule before importing visits; an unknown name gets a hidden profile, and the preview says so.

People with past visits or a valid membership go to "Active client" / "Inactive" in the CRM, not to
"New lead".

## Exports

CSV or XLSX exports of clients, bookings, attendance, memberships, leads, payments and revenue
(the last two need `finance.view`), optionally for a date range. Every export is written to the
audit log.
