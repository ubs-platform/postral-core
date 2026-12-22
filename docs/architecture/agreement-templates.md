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

## Seller texts

A seller can write texts for their own account's sales. The routes are under
`agreement-template/seller/:accountId/...` (`SellerAgreementTemplateController`,
JWT).

- **Access:** reads need view ownership of the account, and changes need edit
  ownership (`ADMIN`/`POSTRAL-ADMIN` bypass this).
- **Seller account:** forced to the route's account. A template of another
  seller, or a platform template, behaves as missing (404).
- **Routes:**
  - `templates/_search`, `templates/:id`;
  - create, update and delete for drafts;
  - `submit`, `withdraw`, `archive`;
  - `copy`, from the seller's own template or from a published platform text;
  - `platform-templates/_search`, which lists the published platform texts.
- **Limit:** at most `MAX_SELLER_OPEN_AGREEMENT_TEMPLATES` (50) non-archived
  templates per seller.
- **Review:** sellers cannot publish.
  - `submit` moves a draft to `IN_REVIEW` (`submittedAt`). Unknown
    placeholders are rejected at this step.
  - While in review, a text cannot be edited. The seller can `withdraw` it
    back to `DRAFT`.
  - An admin publishes it or sends it back with `POST :id/reject {note}`. That
    returns it to `DRAFT` with a `reviewNote`; publishing clears the note.
  - Seller drafts are hidden from the admin routes: `_search` omits them, and
    `GET`, `PUT`, `DELETE` and `publish` return 404 until the seller submits.
  - Admins write platform texts only. Creating a text with `sellerAccountId`
    returns 400, and copying a seller text returns 409.
- **Same as the platform text:** `submit` skips review when title and content
  equal a published platform text of the same key and language (only line-ending
  and leading/trailing whitespace differences are ignored). The platform text's
  product scope must be the draft's scope or inside it. The draft is archived
  without being published, the seller's published text in that same scope is
  archived too, and `submit` returns status `ARCHIVED`. The seller then follows
  the platform text, including later updates. Normal review applies if another
  published text of the seller would still override the platform text.
- **Product scope:** sellers cannot choose `entityGroup`/`entityName`. New texts
  apply to all products and copies keep the scope of their source.
- **Effect:** because seller scope weighs most in resolution, a published
  seller text replaces the platform text for that seller's sales only.
- **Default text:** a seller with no published text of their own uses the
  platform text, including new accounts. Nothing is copied, so platform updates
  reach these sellers. `POST use-default {key, locale}` archives the seller's
  published texts of that key and language. It needs no review because the
  platform text is already approved.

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
must own the customer account (admins excepted, e.g. for the sale
simulation), and external accounts are rejected, because the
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

Each document carries `contentHash = sha256(templateId + "\n" + content)`.

## Presentation and acceptance

Consent is recorded on the server. Postral does not trust a flag sent by the
client.

1. `render` saves an `AgreementPresentation` and returns
   `{id, expiresAt, documents}`. The presentation stores:
   - the user, the customer account and a sale hash (`agreementSaleHash`:
     items without notes, currency, sale mode and account);
   - the normalized context;
   - each document's `{templateId, contentHash}`;
   - `presentedAt`, IP and user agent.

   A presentation expires after 30 minutes (`AGREEMENT_PRESENTATION_TTL_MS`).
2. `POST /agreement-template/presentation/:id/accept` (JWT) records
   `acceptedAt`, IP and user agent when the buyer presses "Onaylıyorum".
   - Only the user it was shown to can accept it. For anyone else it returns
     404, so its existence does not leak.
   - The first acceptance is kept. Accepting again returns it unchanged.
3. `POST /payment` requires a JWT. A non-admin may only use their own customer
   account. A `PURCHASE` init sends `agreementPresentationId`. Init renders the
   texts again using the context stored with the presentation, then rejects
   the init with 409 when:
   - `SALES_AGREEMENTS_NOT_ACCEPTED`: there is no presentation, it was not
     accepted, or it belongs to another user;
   - `SALES_AGREEMENT_CHANGED`: the account or sale hash differs, or a
     rendered document is not among the shown ones. This happens when the
     template, price or buyer data changed;
   - `SALES_AGREEMENT_EXPIRED`: the presentation has expired;
   - `SALES_AGREEMENT_ALREADY_USED`: the presentation was used by another
     payment.

   Init saves the payment, marks the presentation consumed
   (`consumedAt`, `paymentId`, single-use and atomic) and saves one
   `PaymentAgreement` row per document, all in one transaction. Each row
   holds the title, version, locale, seller, encrypted content, hash,
   `acceptedAt`, `presentationId` and `userId`.

If no template resolves for the sale, nothing is required. Consumers decide
which keys are mandatory: Lotus blocks book sales without `PRE_INFORMATION`
and `DISTANCE_SALES`.

### IP addresses

IPs are personal data and are stored encrypted with `CryptionUtil`.
`readClientInfo` takes the address in this order:

1. `X-Real-IP`, which the entry nginx (`tetakent-entry`) overwrites with
   `$remote_addr`;
2. the last `X-Forwarded-For` entry;
3. the socket address.

The first `X-Forwarded-For` entry is ignored because the client can set it.

`GET /payment/:id/agreements` (JWT) returns the decrypted copies to an admin,
the buyer, or a seller of one of the payment's items. Only admins (`ADMIN` or
`POSTRAL-ADMIN`) also receive `audit`: the accepting user, the presentation and
acceptance times, the IP and the user agent.

Sending the copies to the buyer by e-mail (the durable-medium requirement) is
not implemented yet; see [agreement-delivery-plan.md](./agreement-delivery-plan.md). Draft Turkish texts are in
[`docs/agreement-template-drafts/`](../agreement-template-drafts/README.md).
