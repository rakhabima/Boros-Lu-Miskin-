import { pool } from "./db";
import { config } from "./config";
import { readCompletion } from "./aiResponse";

const getMonthRange = (year: number, month: number) => ({
  start: new Date(year, month - 1, 1),
  end: new Date(year, month, 1)
});

async function fetchSummary(userId: number, start?: Date, end?: Date) {
  const bounded = start && end;
  const where = bounded
    ? `user_id = $1 AND created_at >= $2 AND created_at < $3`
    : `user_id = $1`;
  const args = bounded ? [userId, start, end] : [userId];

  const totals = await pool.query(
    `SELECT COALESCE(SUM(amount), 0) AS total FROM expenses WHERE ${where}`,
    args
  );
  const byCategory = await pool.query(
    `SELECT category, SUM(amount) AS total FROM expenses WHERE ${where}
     GROUP BY category ORDER BY total DESC`,
    args
  );

  return {
    total: Number(totals.rows[0]?.total || 0),
    categories: byCategory.rows
  };
}

export async function resolveSummary(userId: number) {
  const now = new Date();
  const current = getMonthRange(now.getFullYear(), now.getMonth() + 1);
  const currentSummary = await fetchSummary(userId, current.start, current.end);
  if (currentSummary.total > 0) {
    return { ...currentSummary, rangeLabel: "current month", generic: false };
  }

  const lastDate = new Date(now.getFullYear(), now.getMonth() - 1, 1);
  const last = getMonthRange(lastDate.getFullYear(), lastDate.getMonth() + 1);
  const lastSummary = await fetchSummary(userId, last.start, last.end);
  if (lastSummary.total > 0) {
    return { ...lastSummary, rangeLabel: "last month", generic: false };
  }

  const allSummary = await fetchSummary(userId);
  return {
    ...allSummary,
    rangeLabel: "all time",
    generic: allSummary.total === 0
  };
}

export async function callOpenRouter(
  summary: Awaited<ReturnType<typeof resolveSummary>>,
  userPrompt: string,
  history: Array<{ role: string; content: string }>
): Promise<{ text: string } | { error: string }> {
  const response = await fetch(`${config.ai.baseUrl}/chat/completions`, {
    method: "POST",
    // Approved fix 2. Without this a hung upstream pins the serverless function
    // to its ceiling and burns quota.
    signal: AbortSignal.timeout(20_000),
    headers: {
      Authorization: `Bearer ${config.ai.apiKey}`,
      "Content-Type": "application/json",
      ...(config.ai.siteUrl ? { "HTTP-Referer": config.ai.siteUrl } : {}),
      ...(config.ai.siteName ? { "X-Title": config.ai.siteName } : {})
    },
    body: JSON.stringify({
      model: config.ai.model,
      stream: false,
      messages: [
        {
          role: "system",
          content:
            "Lo adalah temen tongkrongan yang jago ngatur duit, bukan konsultan kaku. Jawab SELALU pake bahasa Indonesia santai ala anak tongkrongan: pake \"lo\" dan \"gue\", boleh bercanda dan nyindir dikit, tapi tetep jelas dan berguna. Pake HANYA data pengeluaran yang dikasih. Kalau belum ada pengeluaran, kasih saran umum. Singkat aja, paragraf pendek, jangan pake bullet point atau daftar bernomor."
        },
        {
          role: "user",
          content: JSON.stringify({
            range: summary.rangeLabel,
            total: summary.total,
            categories: summary.categories,
            request: userPrompt,
            fallback: summary.generic
              ? "No expenses found. Provide general financial advice."
              : undefined
          })
        },
        ...history
      ],
      temperature: 0.4
    })
  });

  if (!response.ok) {
    // Upstream messages can name providers, model IDs, cooldowns: log, never show.
    const raw = await response.text().catch(() => "");
    let detail = raw.slice(0, 300);
    try {
      detail = JSON.parse(raw)?.error?.message || detail;
    } catch {}
    console.error(`[AI] upstream error status=${response.status}: ${detail}`);
    return { error: "Permintaan ke AI gagal. Coba lagi ya." };
  }
  // Throws on SSE garbage / model-unavailable; actions/insights.ts maps it to the generic error.
  return { text: await readCompletion(response) };
}
