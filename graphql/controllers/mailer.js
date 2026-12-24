// Security alert emails ("your password was changed", ...).
// Sending never throws and never delays the request: an alert that can't be
// sent is logged, and the action it is about still goes ahead.
const nodemailer = require("nodemailer");
const pool = require("../../database");

let transporter = null;
function getTransporter() {
  if (!transporter) {
    transporter = nodemailer.createTransport({
      service: "gmail",
      auth: { user: process.env.EMAIL_USER, pass: process.env.EMAIL_PASSWORD },
    });
  }
  return transporter;
}

const esc = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

async function primaryEmail(userId) {
  const { rows } = await pool.query(
    `SELECT email FROM user_emails WHERE user_id = $1 AND is_primary = TRUE LIMIT 1`,
    [userId]
  );
  return rows[0]?.email || null;
}

/**
 * Send a short security alert to the account's primary email.
 * `lines` are plain sentences; `detail` (time, device) is added below them.
 */
function sendSecurityAlert(userId, subject, lines, detail = {}) {
  (async () => {
    const to = await primaryEmail(userId);
    if (!to) return;
    const when = new Date().toLocaleString("en-IN", { timeZone: "Asia/Kolkata", dateStyle: "medium", timeStyle: "short" });
    const facts = [["When", when + " (India time)"], ...(detail.device ? [["Device", detail.device]] : [])];
    const html =
      lines.map((l) => `<p>${esc(l)}</p>`).join("") +
      `<table cellpadding="4">${facts.map(([k, v]) => `<tr><td><b>${esc(k)}</b></td><td>${esc(v)}</td></tr>`).join("")}</table>` +
      `<p>If this wasn't you, reset your password at https://www.postnew.in/authentication/forgot-password ` +
      `and sign out other devices in Settings, Security.</p><p>PostNew</p>`;
    await getTransporter().sendMail({
      from: `"PostNew" <${process.env.EMAIL_USER}>`,
      to,
      subject: `PostNew: ${subject}`,
      html,
    });
  })().catch((err) => console.warn("Security alert not sent:", err.message));
}

module.exports = { sendSecurityAlert, primaryEmail };
