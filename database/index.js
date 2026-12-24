// const mysql = require('mysql2')

// const pool = mysql.createPool({
//     host: process.env.DB_HOST, 
//     user: process.env.DB_USERNAME, 
//     password: process.env.DB_PASSWORD,
//     database: process.env.DB_DBNAME,
//     waitForConnections: true,
//     connectionLimit: 10,
//     queueLimit: 0
// });

// pool.getConnection((err, conn) => {
//     if(err) console.log(err)
//     console.log("Connected successfully")
// })

// module.exports = pool.promise()

const { Pool } = require('pg');
const fs = require('fs');

// How the connection to the database is encrypted (see deploy/README.md,
// "Database certificate"):
//   DB_SSL_CA=/path/to/ca.pem  encrypt and check the server's certificate
//                              against that file (self-signed or private CA)
//   DB_SSL_VERIFY=on           encrypt and check it against the usual public CAs
//   DB_SSL=off                 no encryption (only for a database on this machine)
//   none of these              encrypt without checking (as before; warns)
function sslOptions() {
    if (/^(off|false|0|no)$/i.test(process.env.DB_SSL || '')) return false;
    if (process.env.DB_SSL_CA) {
        return { ca: fs.readFileSync(process.env.DB_SSL_CA, 'utf8'), rejectUnauthorized: true };
    }
    if (/^(on|true|1|yes)$/i.test(process.env.DB_SSL_VERIFY || '')) return { rejectUnauthorized: true };
    console.warn("Database certificate isn't checked (set DB_SSL_CA or DB_SSL_VERIFY; see deploy/README.md).");
    return { rejectUnauthorized: false };
}

// Create a new Pool instance with connection details
const pool = new Pool({
    user: process.env.DB_USERNAME,
    host: process.env.DB_HOST,
    database: process.env.DB_DBNAME,
    password: process.env.DB_PASSWORD,
    port: process.env.DB_PORT, // Provide your PostgreSQL port
    ssl: sslOptions(),
    // Opening a connection to the database takes about 2 seconds, so keep idle
    // connections for 5 minutes instead of the default 10 seconds.
    idleTimeoutMillis: 5 * 60 * 1000,
    keepAlive: true,
});

// Test the connection
pool.connect((err, client, release) => {
    if (err) {
        return console.error('Error acquiring client', err.stack);
    }
    console.log('Connected successfully');
    release(); // give the startup check's connection back to the pool
});

module.exports = pool;
