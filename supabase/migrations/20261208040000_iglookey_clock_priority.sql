-- iglooKey webhook can own the rental clock ahead of GPS and a keypad PIN.

ALTER TABLE public.bookings
  DROP CONSTRAINT IF EXISTS bookings_checkout_clock_source_check;
ALTER TABLE public.bookings
  ADD CONSTRAINT bookings_checkout_clock_source_check
  CHECK (
    checkout_clock_source IS NULL
    OR checkout_clock_source = ANY (ARRAY['iglookey'::text, 'gps'::text, 'lock'::text, 'manual'::text])
  );

ALTER TABLE public.bookings
  DROP CONSTRAINT IF EXISTS bookings_return_clock_source_check;
ALTER TABLE public.bookings
  ADD CONSTRAINT bookings_return_clock_source_check
  CHECK (
    return_clock_source IS NULL
    OR return_clock_source = ANY (ARRAY['iglookey'::text, 'gps'::text, 'lock'::text, 'manual'::text])
  );

COMMENT ON COLUMN public.bookings.checkout_clock_source IS
  'Who set rented_out_at: iglooKey webhook, GPS yard exit, keypad PIN backup, or a person.';
COMMENT ON COLUMN public.bookings.return_clock_source IS
  'Who set returned_at: iglooKey webhook, GPS yard entry, keypad PIN backup, or a person.';
