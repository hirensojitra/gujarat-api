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

// Create a new Pool instance with connection details
const pool = new Pool({
    user: process.env.DB_USERNAME,
    host: process.env.DB_HOST,
    database: process.env.DB_DBNAME,
    password: process.env.DB_PASSWORD,
    port: process.env.DB_PORT, // Provide your PostgreSQL port
    ssl: {
        rejectUnauthorized: false, // Disable SSL certificate verification if using self-signed certificates
    },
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
