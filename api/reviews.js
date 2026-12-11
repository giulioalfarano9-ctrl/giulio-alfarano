// Recensioni del sito: lettura pubblica, invio pubblico, cancellazione solo per l'amministratore.
// Archivio: Upstash Redis (collegato da Vercel Storage). Nessuna dipendenza npm.
const crypto = require("crypto");

const REDIS_URL = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
const REDIS_TOKEN = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
const ADMIN = process.env.ADMIN_PASSWORD || "";
const KEY = "reviews";

async function redis(cmd) {
  const r = await fetch(REDIS_URL, {
    method: "POST",
    headers: { Authorization: "Bearer " + REDIS_TOKEN, "Content-Type": "application/json" },
    body: JSON.stringify(cmd)
  });
  const j = await r.json();
  if (j.error) throw new Error(j.error);
  return j.result;
}

function isAdmin(req) {
  const given = String(req.headers["x-admin-key"] || "");
  if (!ADMIN || !given) return false;
  const a = crypto.createHash("sha256").update(given).digest();
  const b = crypto.createHash("sha256").update(ADMIN).digest();
  return crypto.timingSafeEqual(a, b);
}

function clean(s, max) {
  return String(s || "").replace(/[\u0000-\u001F\u007F]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
}

async function list() {
  const raw = (await redis(["HGETALL", KEY])) || [];
  const out = [];
  for (let i = 1; i < raw.length; i += 2) {
    try { out.push(JSON.parse(raw[i])); } catch (e) {}
  }
  return out.sort((a, b) => b.ts - a.ts);
}

module.exports = async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  if (!REDIS_URL || !REDIS_TOKEN) return res.status(503).json({ error: "Archivio recensioni non ancora collegato." });

  try {
    if (req.method === "GET") {
      return res.status(200).json({ reviews: await list() });
    }

    if (req.method === "POST") {
      const b = req.body || {};
      if (b.website) return res.status(200).json({ ok: true }); // trappola anti-spam
      const stelle = parseInt(b.stelle, 10);
      const testo = clean(b.testo, 400);
      const anonimo = !!b.anonimo;
      const firma = anonimo ? "Anonimo" : clean(b.firma, 40);
      if (!(stelle >= 1 && stelle <= 5)) return res.status(400).json({ error: "Scegli un voto da 1 a 5 stelle." });
      if (testo.length < 10) return res.status(400).json({ error: "Scrivi almeno una frase sulla tua esperienza." });
      if (!firma) return res.status(400).json({ error: "Inserisci il nome con cui firmarti, oppure scegli Anonimo." });

      // limite: massimo 3 recensioni all'ora dallo stesso indirizzo (salvato solo come impronta, per 1 ora)
      const ip = String(req.headers["x-forwarded-for"] || "").split(",")[0].trim() || "x";
      const ipKey = "rl:" + crypto.createHash("sha256").update(ip + "galf").digest("hex").slice(0, 24);
      const n = await redis(["INCR", ipKey]);
      if (n === 1) await redis(["EXPIRE", ipKey, 3600]);
      if (n > 3) return res.status(429).json({ error: "Hai già inviato diverse recensioni: riprova più tardi." });

      const review = { id: crypto.randomBytes(8).toString("hex"), stelle, testo, firma, ts: Date.now() };
      await redis(["HSET", KEY, review.id, JSON.stringify(review)]);
      return res.status(201).json({ review });
    }

    if (req.method === "DELETE") {
      if (!isAdmin(req)) return res.status(401).json({ error: "Password errata." });
      const id = clean(req.query.id, 40);
      if (!id) return res.status(400).json({ error: "Recensione non indicata." });
      await redis(["HDEL", KEY, id]);
      return res.status(200).json({ ok: true });
    }

    if (req.method === "HEAD" || req.method === "OPTIONS") return res.status(204).end();
    return res.status(405).json({ error: "Metodo non consentito." });
  } catch (e) {
    return res.status(500).json({ error: "Errore temporaneo, riprova tra poco." });
  }
};
