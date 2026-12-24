const jwt = require("jsonwebtoken");
const { tokenFromRequest, verifySessionToken } = require("../graphql/controllers/session-token");

// Sign-in check for REST routes: the session cookie, or the older
// Authorization header. Session tokens get the full check (signed out
// everywhere, 30-day limit) and need a verified email, as other changes do.
const authenticateToken = async (req, res, next) => {
    const token = tokenFromRequest(req);
    if (!token) {
        return res.status(401).json({ message: "Access denied. Please sign in." });
    }

    let decoded;
    try {
        decoded = jwt.verify(token, process.env.JWT_SECRET);
    } catch (err) {
        if (err.name === "TokenExpiredError") {
            return res.status(401).json({ message: "Your session has expired. Please sign in again." });
        }
        return res.status(403).json({ message: "Invalid session. Please sign in again." });
    }

    // Tokens without user_id come from the retired /auth sign-in routes.
    if (!decoded.user_id) {
        req.user = decoded;
        return next();
    }
    try {
        const payload = await verifySessionToken(token);
        if (!payload.email_verified) {
            return res.status(403).json({ message: "Please verify your email address first." });
        }
        req.user = payload;
        return next();
    } catch (err) {
        if (err.name === "SessionError") return res.status(401).json({ message: err.message });
        return next(err);
    }
};

module.exports = authenticateToken;
