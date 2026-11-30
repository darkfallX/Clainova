// How much of a stream has vested at `now` (seconds), in the app's millionths.
export function vestedNow(row, now) {
  if (!row.vestSeconds) return row.amount;
  const elapsed = Math.floor(Math.max(0, now - (row.vestStart ?? row.created ?? now)));
  return elapsed >= row.vestSeconds ? row.amount : Number((BigInt(row.amount) * BigInt(elapsed)) / BigInt(row.vestSeconds));
}
