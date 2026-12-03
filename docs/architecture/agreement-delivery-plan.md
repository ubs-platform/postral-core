# Agreement Delivery Plan

Status: Not started. Recorded: 2026-12-03.

Sale-specific agreement texts are rendered, accepted and stored per payment (see
[agreement-templates.md](./agreement-templates.md)). This document records the
remaining work: delivering the accepted copies to the buyer, and a security gap
found in the payment routes while building the feature.

## 1. Durable-medium delivery

### Why

The Distance Contracts Regulation (Mesafeli Sözleşmeler Yönetmeliği) requires
the seller to give the buyer the contract and the pre-information on a durable
medium (kalıcı veri saklayıcısı), such as e-mail, no later than delivery. A page
the buyer must log in to see (`GET /payment/:id/agreements`) does not reliably
meet this on its own.

### Current state

- `PaymentAgreement` rows hold the accepted texts. Content is encrypted, and the
  rows are written in the same transaction as the payment.
- Postral has no e-mail infrastructure.
- users-mona-mr `notify-webservice` sends e-mail through `EmailService.sendWithTemplate`:
  - It is triggered by `POST /email` or the `email-reset` legacy event.
  - It takes `EmailDto { to, subject, templateName, language, specialVariables }`.
  - It renders a stored HTML template with Handlebars.
  - It does not support attachments.

### Proposed design

1. **Trigger:** when a `PURCHASE` payment becomes `COMPLETED`. Send once per
   payment and only when the payment has `PaymentAgreement` rows. Record the send
   on the payment or on the agreement rows, for example `deliveredAt` and
   `deliveryError`, so retries do not send twice.
2. **Recipient:** the customer account's e-mail address. A gift sale still goes
   to the buyer, not the recipient, because the buyer is the contracting party.
3. **Content:** the agreement Markdown rendered to HTML in Postral, inline in the
   mail body. This needs no mona changes beyond a notify template that outputs
   the HTML unescaped (`{{{agreementsHtml}}}`).
   - **Option:** a PDF attachment needs attachment support in mona
     `EmailDto`/`EmailService` and a PDF renderer in Postral. Defer it unless
     legal review asks for it.
4. **Transport:** emit a mona notify event from Postral's existing
   microservice client. Do not call `POST /email` over HTTP.
   - Confirm which event name and transport Postral can reach in production.
   - Change `@ubs-platform/notify-common` only if needed, then run
     `npm run xr patch-libs ../postralmona/node_modules`.
5. **Failure handling:** a failed send must not affect the payment. Log it
   without the content (the texts contain personal data), keep it retryable,
   and give admins a way to resend from the postral-core payment page.
6. **Privacy:** do not write agreement content to logs or queue dead letters.
   Decrypt it only to build the mail.

### Open questions

- Should a missing buyer e-mail block the sale at render time, or only be
  reported to the admin?
- Should the seller also receive a copy?
- Legal review: is an inline HTML mail enough, or is a PDF required?

## 2. Unauthenticated payment routes (pre-existing)

Unrelated to agreements, but found while adding them:

- `POST /payment` (payment init) and `GET /payment/:id/full` have no
  authentication guard.
- Agreement enforcement still holds. Init renders and checks the texts itself,
  and `GET /payment/:id/agreements` requires a JWT plus buyer, seller or admin
  access.
- However, `:full` exposes payment details to anyone who has a payment ID.

Check which consumers depend on the routes being anonymous:

- the lotus checkout;
- the payment-wait polling;
- external platforms.

Then add `JwtAuthGuard` with the same access rule as `findForPayment`.
