ALTER TABLE "User"
ADD COLUMN "avatarVersion" UUID;

CREATE TABLE "UserAvatar" (
    "userId" TEXT NOT NULL,
    "bytes" BYTEA NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "UserAvatar_pkey"
        PRIMARY KEY ("userId"),

    CONSTRAINT "UserAvatar_valid_size"
        CHECK (
            octet_length("bytes") > 0
            AND octet_length("bytes") <= 131072
        )
);

ALTER TABLE "UserAvatar"
ADD CONSTRAINT "UserAvatar_userId_fkey"
FOREIGN KEY ("userId")
REFERENCES "User"("id")
ON DELETE CASCADE
ON UPDATE CASCADE;
