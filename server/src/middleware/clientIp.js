/**
 * Client IP on Vercel (req.ip — used by the per-IP login limit and Company Wi-Fi
 * attendance).
 *
 * Vercel's edge sets `x-vercel-forwarded-for` (and overwrites `x-forwarded-for`)
 * with the address of the connection it received — it "does not forward external
 * IPs, to prevent IP spoofing" (Vercel docs, request headers). So on Vercel the
 * client IP is taken ONLY from Vercel's header, never from anything the browser
 * sent, and Express trusts exactly one hop. TRUST_PROXY is ignored there (a value
 * copied from Render, e.g. 2 for Cloudflare → Render, would be wrong).
 *
 * If another proxy sits in front of Vercel (Cloudflare "proxied"), Vercel sees that
 * proxy's address instead — which is why api.zorxindia.online must be DNS-only.
 */
export const VERCEL_TRUST_PROXY = 1;

export function vercelClientIp(req, res, next) {
  const fromVercel = req.headers['x-vercel-forwarded-for'] || req.headers['x-real-ip'];
  const source = fromVercel || req.headers['x-forwarded-for'];
  if (source) {
    // A single address in practice; if a list ever arrived, the right-most entry is
    // the one added by the nearest (trusted) hop, never a client-supplied one.
    const entries = String(source).split(',').map((s) => s.trim()).filter(Boolean);
    if (entries.length) req.headers['x-forwarded-for'] = entries[entries.length - 1];
  }
  next();
}
