# bp-booking

The booking service of Bar Praza. It owns the table QR codes, the reservations, the sign-ups to events and the waitlist.

## Table QR codes

- `POST /api/v1/tables/{id}/qr` creates the code of a table. The one before stops working at once.
- `GET /api/v1/qr/{token}` tells a guest which table a code belongs to.
- `GET /internal/qr/{token}` tells bp-ordering the same, with a `qr.resolve` service token.

Only the SHA-256 of a token is stored, so a lost code cannot be printed again: create a new one.

## Reservations

- The web asks for a table (1 to 8 people, every half hour inside the opening hours of bp-venue). The request takes its place at once and the bar confirms or cancels it in the panel.
- `RESERVATION_CAPACITY` is how many people fit at the same time. A table stays taken for two hours. The staff may go over the capacity.
- Confirming, moving or cancelling a request sends an SMS through bp-notify, tried up to five times.
- `reservation.created` is published for the requests of the web only, because it alerts the staff.

`GET /reservations/week?date=` answers the seven days of the week of a date, Monday first, without phones and notes.

## Event sign-ups

An event of bp-content with `rsvp_enabled` takes names until its capacity is full or it starts. The id of the sign-up is what takes it back.

`GET /events/{id}/rsvps?format=csv` downloads the guests as a file for a spreadsheet: name, people and when they answered.

## Waitlist

People who want to know when the bar takes orders again get one notice: a push for a signed-in customer, or an SMS or an email. It goes out on `venue.status`, and a check every minute covers the opening of the day.

## Personal data

Reservations are deleted 90 days after their date, and sign-ups and waitlist entries after 30 days. `customer.erasure_requested` deletes the waitlist entries of the customer.

## Run the checks

```sh
pnpm install
pnpm lint && pnpm typecheck && pnpm format:check && pnpm test:ci
```

The contract is `openapi/booking.yaml` in `@barpraza/contracts`.
