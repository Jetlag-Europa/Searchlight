CREATE TABLE "HiderRoom" (
    "sessionId" TEXT NOT NULL PRIMARY KEY REFERENCES "GameSession"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    "token" TEXT NOT NULL,
    "pending" TEXT
);
CREATE UNIQUE INDEX "HiderRoom_token_key" ON "HiderRoom"("token");
