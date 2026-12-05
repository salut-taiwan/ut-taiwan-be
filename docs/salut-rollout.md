# SALUT contribution and registration update

This branch changes SALUT contributions to NTD 1,700 once during study and
records a Taiwan mobile number and a free-text almamater size on student profiles.

## Before deployment

1. Identify the actual Railway service serving the frontend API and the matching
   Supabase project. Inspect the `public.users` schema before applying SQL.
2. Check the three columns in the verified production database:

   ```sql
   SELECT expected.column_name, actual.data_type, actual.character_maximum_length
   FROM (VALUES ('salut_payment_note'), ('phone_taiwan'), ('almamater_size'))
     AS expected(column_name)
   LEFT JOIN information_schema.columns AS actual
     ON actual.table_schema = 'public' AND actual.table_name = 'users'
     AND actual.column_name = expected.column_name;
   ```

   A NULL data type means the column is absent. Apply only the relevant
   additive migration to restore it. Use `032_salut_payment_note.sql` for the
   payment note and `033_registration_profile_fields.sql` for the phone and
   almamater fields. Both preserve existing student and payment records.
3. Do not rerun migration 022. It historically resets membership records.
4. Run this branch's unit/route tests and a staging registration/payment review.
5. When testing the Vercel frontend branch, optionally set
   `FRONTEND_PREVIEW_URL` to its exact HTTPS origin on the relevant Railway
   backend service. Keep `FRONTEND_URL` on the production website. Wildcard
   preview domains are intentionally not supported.

## Deploy and verify

Deploy the prepared backend code through the verified Railway service after
the additive schema changes are available. Confirm these public responses:

- `/api/config/registration`: `profile_fields_version` equals `1`.
- `/api/config/fees`: `salutMembership.billing` equals `once_per_study` and
  both student fee tiers equal `1700` (the old tier enum remains compatible).

On the existing Vercel preview, check registration, profile editing, login by
email/NIM, receipt upload, pending status, and admin approval/rejection using
dedicated test accounts. These are manual checks until the real staging
services are connected; local tests do not verify real email, storage or DB.

Do not mark all historical expired records paid automatically. The existing
admin must verify their payment history. Existing approved timestamps remain
the basis for the once-per-study status; admin revocation still works.

The new registration form refuses to send data to an older backend that would
silently ignore the two new fields. The backend still accepts the old form
format while frontend and backend deployments are rolled out separately.

If registration is unavailable, the API returns a support reference. Find the
matching `[registration]` entry in Railway logs. SQLSTATE `42703` indicates a
missing column. Check the schema on the database connected to the production
service before applying a migration. Registration validates the mapped
`public.users` columns before it creates a Supabase Auth user. If logs show
`23505` on `users_email_key` or `users_pkey`, direct the student to sign in or
verify their email. An overlong postcode is refused before account creation.

## Operational contacts

The SALUT account modal uses the bank details supplied by the site owner.
Configure the treasurer's WhatsApp number in the frontend's
`NEXT_PUBLIC_SALUT_TREASURER_WHATSAPP` when the owner supplies it. Until then,
the interface directs students to the existing SALUT contact for assistance.
