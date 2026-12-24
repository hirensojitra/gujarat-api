const express = require("express");
const router = express.Router();

const authController = require("../controller/auth.controller");

// Profile photos, used by the app's header and My Account pages.
router.get('/profile-image/:username', authController.getProfileImage);
router.get('/avatar/:id', authController.getImage);

// The older sign-up, sign-in, password reset and user admin routes here used a
// separate "users" table and long-lived tokens. The app signs in through
// GraphQL (login, register, googleAuth, requestPasswordReset...), so those
// routes are switched off: anything else under /auth answers 410 Gone.
router.all('*', (req, res) =>
  res.status(410).json({ error: "This sign-in route is no longer available." })
);

module.exports = router;
