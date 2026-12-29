import { createHash, randomBytes } from "node:crypto";

export const resetResponse = () => ({
  success: true,
  message: "If that account exists, a reset link will be sent. If you do not receive it, contact your administrator."
});
export function resetTokenDigest(token) {
  if (typeof token !== "string" || !/^[a-f0-9]{64}$/.test(token)) return null;
  return "sha256:" + createHash("sha256").update(token, "utf8").digest("hex");
}
export function makeResetToken() {
  const token = randomBytes(32).toString("hex");
  return { token, digest: resetTokenDigest(token) };
}
export function validResetPassword(password) {
  return typeof password === "string" && password.length >= 8 &&
    Buffer.byteLength(password, "utf8") <= 72;
}
// The user row serializes redemption of different tokens for the same account.
// Never accept previously stored plaintext tokens: their delivery cannot be verified.
export async function redeemResetToken(pool, digest, passwordHash) {
  if (!/^sha256:[a-f0-9]{64}$/.test(digest || "") || !passwordHash) return false;
  const client = await pool.connect();
  let open = false, destroy = false;
  try {
    await client.query("BEGIN"); open = true;
    const found = await client.query(
      "SELECT user_id FROM password_reset_tokens WHERE reset_token=$1 AND used_at IS NULL AND expires_at>NOW()", [digest]);
    if (found.rows.length !== 1) { await client.query("ROLLBACK"); open=false; return false; }
    const userId = found.rows[0].user_id;
    const user = await client.query("SELECT id FROM users WHERE id=$1 AND is_active IS DISTINCT FROM FALSE FOR UPDATE", [userId]);
    if (user.rows.length !== 1) { await client.query("ROLLBACK"); open=false; return false; }
    const claimed = await client.query(
      "UPDATE password_reset_tokens SET used_at=NOW() WHERE reset_token=$1 AND user_id=$2 AND used_at IS NULL AND expires_at>NOW() RETURNING id", [digest,userId]);
    if (claimed.rows.length !== 1) { await client.query("ROLLBACK"); open=false; return false; }
    const changed = await client.query("UPDATE users SET password_hash=$1 WHERE id=$2 RETURNING id",[passwordHash,userId]);
    if (changed.rows.length !== 1) throw new Error("RESET_UPDATE_FAILED");
    await client.query("UPDATE password_reset_tokens SET used_at=NOW() WHERE user_id=$1 AND used_at IS NULL",[userId]);
    try { await client.query("COMMIT"); open=false; }
    catch (error) { destroy=true; throw error; }
    return true;
  } catch (error) {
    if(open) try { await client.query("ROLLBACK"); } catch { destroy=true; }
    throw error;
  } finally { client.release(destroy); }
}
