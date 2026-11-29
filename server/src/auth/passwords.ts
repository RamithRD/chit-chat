import {
  randomBytes,
  scrypt,
  timingSafeEqual,
  type ScryptOptions,
} from 'node:crypto';

// N=2^15, r=8, p=3 is one of OWASP's recommended scrypt settings. It needs
// about 32 MB per hash, which sits right at Node's default maxmem, so the
// limit is raised explicitly.
const PARAMS = { N: 2 ** 15, r: 8, p: 3 };
const MAXMEM = 64 * 1024 * 1024;
const SALT_BYTES = 16;
const KEY_BYTES = 32;

function derive(
  password: string,
  salt: Buffer,
  keyLength: number,
  options: ScryptOptions,
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password, salt, keyLength, options, (err, key) =>
      err ? reject(err) : resolve(key),
    );
  });
}

// The parameters are stored next to the salt and hash so they can be raised
// later without locking out users whose hashes used the old ones.
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(SALT_BYTES);
  const key = await derive(password, salt, KEY_BYTES, {
    ...PARAMS,
    maxmem: MAXMEM,
  });
  const { N, r, p } = PARAMS;
  return [
    'scrypt',
    N,
    r,
    p,
    salt.toString('base64'),
    key.toString('base64'),
  ].join('$');
}

export async function verifyPassword(
  password: string,
  stored: string,
): Promise<boolean> {
  const [scheme, N, r, p, salt, hash] = stored.split('$');
  if (scheme !== 'scrypt' || !salt || !hash) return false;
  const expected = Buffer.from(hash, 'base64');
  try {
    const actual = await derive(
      password,
      Buffer.from(salt, 'base64'),
      expected.length,
      { N: Number(N), r: Number(r), p: Number(p), maxmem: MAXMEM },
    );
    return timingSafeEqual(actual, expected);
  } catch {
    // A corrupt stored value must read as "wrong password", not a 500.
    return false;
  }
}
