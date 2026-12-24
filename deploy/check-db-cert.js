// Which database encryption setting works here? Run on the server, from the
// API folder:  node deploy/check-db-cert.js
// It tries each way of connecting and prints what to put in .env. It changes
// nothing.
require("dotenv").config();
const { Client } = require("pg");
const fs = require("fs");

const base = {
  user: process.env.DB_USERNAME,
  host: process.env.DB_HOST,
  database: process.env.DB_DBNAME,
  password: process.env.DB_PASSWORD,
  port: process.env.DB_PORT,
  connectionTimeoutMillis: 10000,
};

async function attempt(name, ssl) {
  const c = new Client({ ...base, ssl });
  try {
    await c.connect();
    await c.query("SELECT 1");
    console.log(`  works: ${name}`);
    return true;
  } catch (err) {
    console.log(`  fails: ${name} (${err.message})`);
    return false;
  } finally {
    await c.end().catch(() => {});
  }
}

(async () => {
  console.log(`Database ${base.host}:${base.port || 5432}`);
  const ca = process.env.DB_SSL_CA;
  if (ca) {
    if (await attempt(`certificate checked against ${ca}`, { ca: fs.readFileSync(ca, "utf8"), rejectUnauthorized: true })) {
      return console.log("\nAll good: DB_SSL_CA is set and works.");
    }
  }
  if (await attempt("certificate checked against public CAs", { rejectUnauthorized: true })) {
    return console.log("\nAdd to .env:  DB_SSL_VERIFY=on   then restart the API.");
  }
  const loose = await attempt("encrypted, certificate not checked (current setting)", { rejectUnauthorized: false });
  const local = /^(localhost|127\.0\.0\.1|::1)$/.test(String(base.host));
  console.log(
    loose
      ? "\nThe certificate can't be checked with public CAs (likely self-signed). Copy the database server's CA " +
          "certificate to this machine (for PostgreSQL usually root.crt or the server.crt it signs), then add " +
          "DB_SSL_CA=/path/to/that.crt to .env and run this again."
      : "\nNo encrypted connection worked."
  );
  if (local) console.log("The database is on this machine: DB_SSL=off is also fine.");
})();
