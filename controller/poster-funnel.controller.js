// How many visitors open a poster page, make their poster, and save it
// (download or send). One row per poster per day, three numbers, nothing about
// the visitor. A visitor counts once per step per poster every 30 minutes; the
// address used for that is held in memory only and never stored.
const pool = require("../database/index");
const { onceIn } = require("../graphql/controllers/attempt-limiter");
const { clientIp } = require("../graphql/controllers/client-ip");

const STEPS = { open: "opened", made: "made", saved: "saved" };

let ready = null;
function ensureTable() {
  ready =
    ready ||
    pool
      .query(
        `CREATE TABLE IF NOT EXISTS poster_funnel (
           post_id VARCHAR(100) NOT NULL,
           day DATE NOT NULL,
           opened INTEGER NOT NULL DEFAULT 0,
           made INTEGER NOT NULL DEFAULT 0,
           saved INTEGER NOT NULL DEFAULT 0,
           PRIMARY KEY (post_id, day)
         )`
      )
      .catch((err) => {
        ready = null;
        throw err;
      });
  return ready;
}

const funnelController = {
  /** POST /funnel/:id  { step: "open" | "made" | "saved" } — always answers 204. */
  count: async (req, res) => {
    const { id } = req.params;
    const column = STEPS[req.body && req.body.step];
    if (!column || !/^[A-Za-z0-9_-]{1,100}$/.test(id)) return res.status(400).json({ error: "Unknown step." });
    res.status(204).end();
    const ip = clientIp(req);
    if (ip && !onceIn("funnel", `${ip}|${id}|${column}`, 30 * 60 * 1000)) return;
    try {
      await ensureTable();
      // Only posters that exist are counted; the day is India's date.
      await pool.query(
        `INSERT INTO poster_funnel (post_id, day, ${column})
           SELECT id, (NOW() AT TIME ZONE 'Asia/Kolkata')::date, 1 FROM post_details WHERE id = $1
         ON CONFLICT (post_id, day) DO UPDATE SET ${column} = poster_funnel.${column} + 1`,
        [id]
      );
    } catch (err) {
      console.error("Poster funnel count failed:", err.message);
    }
  },

  /** GET /funnel?days=30 (admins): totals per poster, { [postId]: { opened, made, saved } }. */
  all: async (req, res) => {
    const days = Math.min(Math.max(parseInt(req.query.days, 10) || 30, 1), 365);
    try {
      await ensureTable();
      const { rows } = await pool.query(
        `SELECT post_id, SUM(opened)::int AS opened, SUM(made)::int AS made, SUM(saved)::int AS saved
           FROM poster_funnel
          WHERE day > (NOW() AT TIME ZONE 'Asia/Kolkata')::date - $1::int
          GROUP BY post_id`,
        [days]
      );
      const totals = {};
      for (const r of rows) totals[r.post_id] = { opened: r.opened, made: r.made, saved: r.saved };
      res.json({ days, totals });
    } catch (err) {
      console.error("Poster funnel read failed:", err.message);
      res.status(500).json({ error: "Internal Server Error" });
    }
  },

  /** GET /funnel/:id?days=30 (admins): totals and one row per day, newest first. */
  get: async (req, res) => {
    const days = Math.min(Math.max(parseInt(req.query.days, 10) || 30, 1), 365);
    try {
      await ensureTable();
      const { rows } = await pool.query(
        `SELECT to_char(day, 'YYYY-MM-DD') AS day, opened, made, saved
           FROM poster_funnel
          WHERE post_id = $1 AND day > (NOW() AT TIME ZONE 'Asia/Kolkata')::date - $2::int
          ORDER BY day DESC`,
        [req.params.id, days]
      );
      const total = rows.reduce(
        (t, r) => ({ opened: t.opened + r.opened, made: t.made + r.made, saved: t.saved + r.saved }),
        { opened: 0, made: 0, saved: 0 }
      );
      res.json({ days, total, rows });
    } catch (err) {
      console.error("Poster funnel read failed:", err.message);
      res.status(500).json({ error: "Internal Server Error" });
    }
  },
};

module.exports = funnelController;
