-- Additive, identity-bound mentions in project General channel. No existing messages modified.
ALTER TABLE "ProjectGeneralMessage" ADD COLUMN "mentionedUserIds" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
