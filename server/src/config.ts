export const config = {
  port: Number(process.env.PORT ?? 3000),
  databaseUrl:
    process.env.DATABASE_URL ??
    'postgres://chitchat:chitchat@localhost:5432/chitchat',
  // Off by default because browsers drop Secure cookies on plain
  // http://localhost, which is how the Docker stack is reviewed.
  cookieSecure: process.env.COOKIE_SECURE === 'true',
  // Creates the demo accounts on start. For local demos only: their password
  // is public, so this must never be on where real people sign up.
  seedDemoUsers: process.env.SEED_DEMO_USERS === 'true',
  // Fixed by docs/PROTOCOL.md rather than configurable; it lives here so the
  // cookie's Max-Age and the session row's expiry cannot drift apart.
  sessionTtlSeconds: 7 * 24 * 60 * 60,
};
