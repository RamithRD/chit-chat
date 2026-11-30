import { pool } from '../db/pool.js';
import { hashPassword } from './passwords.js';

// Known to everyone who reads this repo, which is the point: someone trying
// the app locally can sign in as two people without registering first. It
// is also why seeding must stay off anywhere real users sign up.
export const DEMO_USERNAMES = ['alice', 'bob'];
export const DEMO_PASSWORD = 'chitchat-demo';

export async function seedDemoUsers(): Promise<void> {
  for (const username of DEMO_USERNAMES) {
    // An account that already exists is left exactly as it is, password
    // included, so a restart never changes anything.
    await pool.query(
      `insert into users (username, password_hash)
       values ($1, $2)
       on conflict (username) do nothing`,
      [username, await hashPassword(DEMO_PASSWORD)],
    );
  }
}
