CREATE EXTENSION IF NOT EXISTS pg_cron;
CREATE EXTENSION IF NOT EXISTS pg_net;

CREATE FUNCTION expense_private.configure_automation(function_url text, cron_secret text)
RETURNS bigint
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
DECLARE
  secret_name text;
  secret_value text;
  existing_id uuid;
BEGIN
  FOR secret_name, secret_value IN
    SELECT * FROM (VALUES ('expense_function_url', function_url), ('expense_cron_secret', cron_secret)) AS config(name, value)
  LOOP
    SELECT s.id INTO existing_id FROM vault.secrets s WHERE s.name = secret_name;
    IF existing_id IS NULL THEN
      PERFORM vault.create_secret(secret_value, secret_name);
    ELSE
      PERFORM vault.update_secret(existing_id, secret_value);
    END IF;
  END LOOP;

  RETURN cron.schedule('expense-minute', '* * * * *', $job$
    SELECT net.http_post(
      url := (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'expense_function_url') || '/internal/tick',
      headers := jsonb_build_object(
        'content-type', 'application/json',
        'x-expense-cron-secret', (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'expense_cron_secret')
      ),
      body := '{}'::jsonb,
      timeout_milliseconds := 100000
    )
  $job$);
END
$$;

REVOKE EXECUTE ON FUNCTION expense_private.configure_automation(text, text) FROM PUBLIC, anon, authenticated;
