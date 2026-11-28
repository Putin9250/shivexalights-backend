import { createPublicKey, createHash, randomBytes, scrypt, timingSafeEqual, verify } from "node:crypto";
import { promisify } from "node:util";

const derive = promisify(scrypt);
export const adminScryptOptions = { N: 32768, r: 8, p: 3, maxmem: 48 * 1024 * 1024 };
let activeHashes = 0;
const sessions = new Map();
const SESSION_MS = 30 * 60_000;
const bearer = (req) => /^Bearer ([^\s]+)$/.exec(req.get("Authorization") || "")?.[1];
const digest = (value) => createHash("sha256").update(value).digest("hex");
const noStore = (res) => res.set("Cache-Control", "no-store");

export function requestLimit(max, windowMs, keyFor = (req) => req.ip) {
  const windows = new Map();
  let nextCleanup = 0;
  return (req, res, next) => {
    const now = Date.now();
    if (now >= nextCleanup) {
      for (const [key, bucket] of windows) if (bucket.until <= now) windows.delete(key);
      nextCleanup = now + windowMs;
    }
    const key = keyFor(req);
    let bucket = windows.get(key);
    if (!bucket || bucket.until <= now) {
      if (!bucket && windows.size >= 10_000) return res.status(429).json({ error: "Try again later." });
      bucket = { count: 0, until: now + windowMs };
      windows.set(key, bucket);
    }
    if (++bucket.count > max) {
      res.set("Retry-After", String(Math.ceil((bucket.until - now) / 1000)));
      return res.status(429).json({ error: "Too many requests. Try again later." });
    }
    next();
  };
}

export function requireAdmin(req, res, next) {
  noStore(res);
  const token = bearer(req);
  const key = token && /^[a-f0-9]{64}$/.test(token) ? digest(token) : null;
  if (!key || !(sessions.get(key) > Date.now())) {
    if (key) sessions.delete(key);
    return res.status(401).json({ error: "Sign in as an administrator." });
  }
  req.adminSession = key;
  next();
}

export function registerAdminAuth(app) {
  app.post("/api/admin/login", requestLimit(8, 15 * 60_000), requestLimit(60, 15 * 60_000, () => "admin"), async (req, res) => {
    noStore(res);
    const allowedEmail = process.env.ADMIN_EMAIL?.trim().toLowerCase();
    const hash = /^([a-f0-9]{32,128}):([a-f0-9]{128})$/i.exec(process.env.ADMIN_PASSWORD_HASH || "");
    if (!allowedEmail || !hash) return res.status(503).json({ error: "Admin sign-in has not been configured." });
    const { email, password } = req.body || {};
    if (typeof email !== "string" || email.length > 254 || typeof password !== "string" || !password || password.length > 256) {
      return res.status(401).json({ error: "Invalid email or password." });
    }
    const [, salt, expected] = hash;
    if (activeHashes >= 2) return res.status(429).json({ error: "Sign-in is busy. Try again shortly." });
    let actual;
    activeHashes += 1;
    try {
      actual = await derive(password, Buffer.from(salt, "hex"), 64, adminScryptOptions);
    } finally {
      activeHashes -= 1;
    }
    const emailMatches = timingSafeEqual(Buffer.from(digest(email.trim().toLowerCase()), "hex"), Buffer.from(digest(allowedEmail), "hex"));
    if (!timingSafeEqual(actual, Buffer.from(expected, "hex")) || !emailMatches) {
      return res.status(401).json({ error: "Invalid email or password." });
    }
    const now = Date.now();
    for (const [key, expires] of sessions) if (expires <= now) sessions.delete(key);
    if (sessions.size >= 64) sessions.delete(sessions.keys().next().value);
    const token = randomBytes(32).toString("hex");
    sessions.set(digest(token), now + SESSION_MS);
    return res.json({ token, expiresIn: SESSION_MS / 1000 });
  });
  app.get("/api/admin/session", requireAdmin, (req, res) => {
    const expiresIn = Math.max(0, Math.ceil((sessions.get(req.adminSession) - Date.now()) / 1000));
    res.json({ expiresIn });
  });
  app.post("/api/admin/logout", requireAdmin, (req, res) => {
    sessions.delete(req.adminSession);
    res.sendStatus(204);
  });
}

export function makeCustomerAuth(allowedOrigins) {
  let key;
  try {
    key = createPublicKey((process.env.CLERK_JWT_KEY || "").replace(/\\n/g, "\n"));
  } catch {
    // Protected routes fail closed while the Clerk verification key is missing.
  }
  const issuer = process.env.CLERK_ISSUER?.replace(/\/$/, "");
  return (req, res, next) => {
    noStore(res);
    if (!key || key.asymmetricKeyType !== "rsa" || !issuer) {
      return res.status(503).json({ error: "Customer authentication is unavailable." });
    }
    const token = bearer(req);
    try {
      if (!token || token.length > 8192 || !/^[\w-]+\.[\w-]+\.[\w-]+$/.test(token)) throw new Error();
      const [header, body, signature] = token.split(".");
      const { alg } = JSON.parse(Buffer.from(header, "base64url"));
      if (alg !== "RS256" || !verify("RSA-SHA256", Buffer.from(header + "." + body), key, Buffer.from(signature, "base64url"))) throw new Error();
      const claims = JSON.parse(Buffer.from(body, "base64url"));
      const now = Math.floor(Date.now() / 1000);
      if (claims.iss !== issuer || !allowedOrigins.has(claims.azp) ||
          !Number.isFinite(claims.exp) || claims.exp <= now || !Number.isFinite(claims.nbf) || claims.nbf > now + 5 ||
          !/^user_[A-Za-z0-9]+$/.test(claims.sub || "") || !/^sess_[A-Za-z0-9]+$/.test(claims.sid || "") ||
          (claims.sts && claims.sts !== "active") || claims.act) throw new Error();
      req.customerId = claims.sub;
      next();
    } catch {
      res.status(401).json({ error: "Sign in to continue." });
    }
  };
}
