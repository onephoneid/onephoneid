const KV_REST_API_URL = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
const KV_REST_API_TOKEN = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;

function sendJson(response, statusCode, payload) {
  response.statusCode = statusCode;
  response.setHeader("Content-Type", "application/json; charset=utf-8");
  response.end(JSON.stringify(payload));
}

function normalizeEmail(email) {
  return String(email || "").trim().toLowerCase();
}

function userKey(email) {
  return `catatduit:user:${email}`;
}

function transactionsKey(email) {
  return `catatduit:transactions:${email}`;
}

function assertStorageReady() {
  if (!KV_REST_API_URL || !KV_REST_API_TOKEN) {
    const error = new Error("Penyimpanan online belum tersedia. Aktifkan Vercel Storage atau Upstash Redis di project ini.");
    error.statusCode = 503;
    throw error;
  }
}

async function readBody(request) {
  const chunks = [];
  for await (const chunk of request) {
    chunks.push(chunk);
  }

  if (!chunks.length) return {};
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

async function kvCommand(command) {
  assertStorageReady();

  const response = await fetch(KV_REST_API_URL, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${KV_REST_API_TOKEN}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify(command)
  });

  const data = await response.json().catch(() => ({}));
  if (!response.ok || data.error) {
    const error = new Error(data.error || "Penyimpanan online gagal diakses.");
    error.statusCode = 502;
    throw error;
  }

  return data.result;
}

async function getJson(key, fallback) {
  const value = await kvCommand(["GET", key]);
  if (!value) return fallback;
  if (typeof value === "string") return JSON.parse(value);
  return value;
}

async function setJson(key, value) {
  await kvCommand(["SET", key, JSON.stringify(value)]);
}

async function requireUser(email, passwordHash) {
  const user = await getJson(userKey(email), null);
  if (!user) {
    const error = new Error("Email belum terdaftar.");
    error.statusCode = 404;
    throw error;
  }

  if (user.passwordHash !== passwordHash) {
    const error = new Error("Password tidak cocok.");
    error.statusCode = 401;
    throw error;
  }

  return user;
}

module.exports = async function handler(request, response) {
  if (request.method === "OPTIONS") {
    response.statusCode = 204;
    response.end();
    return;
  }

  if (request.method !== "POST") {
    sendJson(response, 405, { message: "Metode tidak didukung." });
    return;
  }

  try {
    const body = await readBody(request);
    const action = body.action;
    const email = normalizeEmail(body.email);
    const passwordHash = String(body.passwordHash || "");

    if (!email || !passwordHash) {
      sendJson(response, 400, { message: "Email dan password wajib diisi." });
      return;
    }

    if (action === "register") {
      const existingUser = await getJson(userKey(email), null);
      if (existingUser) {
        sendJson(response, 409, { message: "Email ini sudah terdaftar. Silakan masuk." });
        return;
      }

      await setJson(userKey(email), {
        email,
        passwordHash,
        emailVerified: true,
        createdAt: new Date().toISOString()
      });
      await setJson(transactionsKey(email), []);
      sendJson(response, 200, { transactions: [] });
      return;
    }

    if (action === "login") {
      await requireUser(email, passwordHash);
      const transactions = await getJson(transactionsKey(email), []);
      sendJson(response, 200, { transactions: Array.isArray(transactions) ? transactions : [] });
      return;
    }

    if (action === "save-transactions") {
      await requireUser(email, passwordHash);
      const transactions = Array.isArray(body.transactions) ? body.transactions : [];
      await setJson(transactionsKey(email), transactions);
      sendJson(response, 200, { saved: true });
      return;
    }

    sendJson(response, 400, { message: "Aksi tidak dikenal." });
  } catch (error) {
    sendJson(response, error.statusCode || 500, {
      message: error.message || "Terjadi kesalahan pada penyimpanan online."
    });
  }
};
