// Message ids are 64-bit numbers sent as strings. They are compared as
// strings on purpose: Number() would round the large ones, and a plain
// string comparison would put "100" before "99".
export function compareIds(a: string, b: string): number {
  if (a.length !== b.length) return a.length - b.length;
  if (a === b) return 0;
  return a < b ? -1 : 1;
}
