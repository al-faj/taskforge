ALTER TABLE "User"
ADD COLUMN "authVersion" INTEGER NOT NULL DEFAULT 0;

ALTER TABLE "User"
ADD CONSTRAINT "User_authVersion_nonnegative"
CHECK ("authVersion" >= 0);

CREATE TABLE "PasswordResetToken" (
    "userId" TEXT NOT NULL,
    "tokenHash" VARCHAR(64) NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PasswordResetToken_pkey"
        PRIMARY KEY ("userId"),

    CONSTRAINT "PasswordResetToken_valid_hash"
        CHECK ("tokenHash" ~ '^[0-9a-f]{64}$'),

    CONSTRAINT "PasswordResetToken_valid_expiry"
        CHECK ("expiresAt" > "createdAt")
);

CREATE UNIQUE INDEX "PasswordResetToken_tokenHash_key"
ON "PasswordResetToken" ("tokenHash");

CREATE INDEX "PasswordResetToken_expiresAt_idx"
ON "PasswordResetToken" ("expiresAt");

ALTER TABLE "PasswordResetToken"
ADD CONSTRAINT "PasswordResetToken_userId_fkey"
FOREIGN KEY ("userId")
REFERENCES "User" ("id")
ON DELETE CASCADE ON UPDATE CASCADE;
