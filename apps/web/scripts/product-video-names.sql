-- Fictional display names for the disposable product-video database only.
BEGIN;

UPDATE "organization"
SET "name" = 'عطور غيمة وعود'
WHERE "slug" = 'baynun-demo';

UPDATE "user"
SET "name" = 'ندى من فريق العطور'
WHERE "email" = 'me+org-owner@baynun.test';

COMMIT;
