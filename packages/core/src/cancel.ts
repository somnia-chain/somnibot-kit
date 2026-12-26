/**
 * @license
 * Copyright DreamDEX S.A.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://github.com/somnia-chain/somnibot-kit/blob/main/LICENSE
 */

import type { Pool } from "./pool.js";

const errText = (err: unknown) => (err instanceof Error ? err.message : String(err)).split("\n")[0];

/**
 * Cancel one spot order without letting a failure stop the caller's loop.
 * "cancelled": pulled now. "gone": the cancel failed because the order had
 * already filled or been pulled. "failed": it may still be resting, so keep
 * tracking it and do not place its replacement.
 *
 * After a failed cancel the pool's own order list decides. If that read fails
 * too, the answer is "failed": unknown is not gone.
 */
export async function tryCancelOrder(
  pool: Pick<Pool, "cancel" | "openOrderIds">,
  orderId: bigint,
  log: (msg: string) => void,
): Promise<"cancelled" | "gone" | "failed"> {
  try {
    await pool.cancel(orderId);
    return "cancelled";
  } catch (err) {
    try {
      if (!(await pool.openOrderIds()).includes(orderId)) return "gone";
    } catch {
      // Could not read the list: treat the order as still resting.
    }
    log(`cancel ${orderId} failed, the order may still be resting: ${errText(err)}`);
    return "failed";
  }
}
