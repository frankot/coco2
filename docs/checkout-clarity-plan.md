# Checkout clarity plan

Branch: `checkout-clarity`. Push to `main` deploys to production, so nothing is pushed without approval.

## Safety rules

- No schema change, no migration, no writes to the production database.
- Local tests never submit a real order: the server action is intercepted in the browser.
- Analytics hosts are blocked in test browsers.

## Decisions

| Topic | Decision |
|-------|----------|
| Form length | Not shortened |
| Delivery time | One global text above the methods: "Dostawa do 3 dni roboczych" |
| "Darmowa dostawa" claims | Removed from cart drawer and homepage |
| Point price | Exact per carrier, both prices visible before choice |
| Starting state | No delivery method selected |
| Payment retry without delivery cost | Fixed now, separate commit |

## Facts checked on live data (read-only)

- Products: "Dr. Coco 1L" (pack 6, 71,94 zł), "Dr. Coco 280ml" (pack 12, 89,88 zł).
- Apaczka prices were identical for 00-950, 30-001 and 84-150, so prices can be shown before the address is typed.
- 1 pack: InPost Kurier 14,44 / DPD Kurier 25,19 / DHL 27,76 / DPD Pickup 12,57 / InPost Paczkomat 16,32.

## Step 1: payment retry (commit 1)

- `src/lib/order-line-items.ts`: shared Stripe line items built from a saved order, delivery included.
- Used by `api/payments/stripe/retry-checkout-session` and `kasa/zlozone-zamowienie/[orderId]?retry=true`.
- Check: items + delivery - discount = `pricePaidInCents`.

## Step 2: delivery

- Quote prices on entry with a neutral postal code, re-quote when the real address is valid.
- Price next to every method. Method without a price is disabled.
- Point row lists DPD Pickup and InPost Paczkomat prices; exact price after a point is chosen.
- Map limited to DPD and InPost (no DHL point service exists on the account).
- Remove the hidden DPD Kurier default. Order blocked until delivery is chosen and priced.
- Quote tied to cart contents: changing quantity blocks ordering until the new price arrives.
- Apaczka unavailable after 3 tries: 15 zł shown and charged (today it is charged but hidden).
- Preorder products included in the valuation endpoint. Preorder and HURT do not show the 3-day text.

## Step 3: order summary

- `src/lib/pack-label.ts`: "Zestaw 6 × 1 l" from product name + `itemsPerPack`.
- Used in checkout, Stripe payment screen, confirmation page, confirmation email, account order page.

## Step 4: order of steps and total

- 1 Dane, 2 Dostawa, 3 Płatność, then consents, total, order button.
- Note by the button: BLIK or card is chosen on the next screen (online payment only).
- Phone: full breakdown and total directly above the button.
- Discount recalculated when quantity changes, so the shown total equals the charged total.

## Step 5: newsletter

- Already unchecked by default and not required. Label gets "(opcjonalnie)"; verified in a clean session.

## Step 6: verification

- Type check and production build.
- Browser run on phone and desktop: prices, steps, total, blocked submit, payload sent to the server action.
- Retry line items checked against the saved total.

## Step 7: follow-up fixes

- Order button: "Zamówienie z obowiązkiem zapłaty".
- `src/lib/shipping-quote.ts`: one server-side source of delivery prices for checkout display and order creation.
- `src/lib/shipping-services.ts`: allowed couriers and point services, shared by browser and server.
- `createOrder` computes the price itself. If it differs from the price shown, nothing is saved and the customer sees the new price.
- `create-checkout-session` builds the payment only from the saved order.
- Regulamin: 3 working days, new button name, new PDF `regulamin-drcoco-2026-12-14.pdf` (old one kept).
- Tested end to end on an isolated local database with a fake Stripe server.
