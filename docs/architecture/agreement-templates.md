# Agreement Templates

Legal texts that buyers accept before a sale (for example the pre-information
form `PRE_INFORMATION` and the distance sales contract `DISTANCE_SALES`) are
stored as Markdown templates in `AgreementTemplate`
(`libs/postral-entities`). The DTO, the placeholder list and the helpers that
find placeholders are in `libs/payment-common/src/dto/agreement-template.dto.ts`.

## Versions and scope

- Each row is one version. A template's scope is `key + locale + entityGroup +
  entityName + sellerAccountId`; an empty scope field matches every value.
  `entityName` requires `entityGroup`.
- `DRAFT` rows are editable and deletable. `PUBLISHED` and `ARCHIVED` rows
  cannot be changed, so accepted texts stay reproducible. To change a published
  text, copy it to a new draft (`POST :id/copy`) and publish the copy.
- Publishing (`POST :id/publish`) runs in a transaction that locks the scope's
  rows. It assigns the scope's highest version plus one and archives the
  scope's previous `PUBLISHED` row, so each scope has at most one published
  version.
- `POST :id/archive` unpublishes. Sales in that scope then fall back to a more
  general template, if one exists.
- Publishing is rejected if the content uses a placeholder that is not in
  `AGREEMENT_TEMPLATE_PLACEHOLDERS`; drafts may contain unknown placeholders.

## Resolution

`GET /agreement-template/resolve?key=&locale=&entityGroup=&entityName=&sellerAccountId=`
is public: published texts are shown to buyers. It returns the published
template that matches the sale context most specifically. The weights are seller
4, entity name 2 and entity group 1, and a template whose non-empty scope field
differs from the context is excluded. If nothing matches, it returns 404
`AGREEMENT_TEMPLATE_NOT_FOUND`. Placeholders are returned unfilled; use `render`
for sale-specific texts.

All other routes (`_search`, `GET/PUT/DELETE :id`, `POST`, `publish`,
`archive`, `copy`) require the `ADMIN` or `POSTRAL-ADMIN` role. The admin UI
is at `/admin/agreement-templates` in lotus-web's `postral-core` app.

## Rendering for a sale

`POST /agreement-template/render` (JWT) takes the sale's `items`,
`customerAccountId`, `currency`, `saleMode` and the optional context
(`locale`, default `tr-tr`; `paymentChannelId`; `variationLabels`). The caller
must own the customer account, and external accounts are rejected, because the
filled texts contain the buyer's personal data. `AgreementRenderService`:

- calculates the totals with the same order calculation as payment init;
- groups items by seller, entity group and entity name, and fills each group's
  most specific published template per key;
- takes the buyer's name, e-mail, phone and default address from the customer
  account, and the seller's from the seller account. The seller's tax number is
  shown only for `COMMERCIAL` sellers, so an individual seller's TCKN never
  appears;
- formats money and dates with `Intl` (dates in `Europe/Istanbul`). Values are
  Markdown- and HTML-escaped by `escapeAgreementValue`; a missing value
  becomes `—`.

Each result carries `contentHash = sha256(templateId + "\n" + content)`.

## Acceptance snapshot

A `PURCHASE` payment init may send `agreements: [{templateId, contentHash}]`
together with the same `agreementContext`. Init renders the texts again and
requires every rendered document to be accepted unchanged:

- 409 `SALES_AGREEMENTS_NOT_ACCEPTED`: a rendered document was not accepted;
- 409 `SALES_AGREEMENT_CHANGED`: a hash differs, so the template, price or
  buyer data changed since the buyer saw it.

Init then saves the payment and one `PaymentAgreement` row per document
(title, version, locale, seller, encrypted content, hash, acceptedAt) in one
transaction. If no template resolves for the sale, nothing is required;
consumers decide which keys are mandatory (Lotus blocks book sales without
`PRE_INFORMATION` and `DISTANCE_SALES`).

`GET /payment/:id/agreements` (JWT) returns the decrypted copies to an admin,
the buyer, or a seller of one of the payment's items.

Sending the copies to the buyer by e-mail (the durable-medium requirement) is
not implemented yet; see [agreement-delivery-plan.md](./agreement-delivery-plan.md). Draft Turkish texts are in
[`docs/agreement-template-drafts/`](../agreement-template-drafts/README.md).
