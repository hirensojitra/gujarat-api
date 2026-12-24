// Profile photos for the app's header and My Account pages.
//
// The older sign-up, sign-in, password reset and user admin handlers that
// lived here used a separate "users" table and were retired (their routes
// answer 410); the app signs in through GraphQL.
const pool = require("../database/index");
const path = require("path");
const fs = require("fs");
const sharp = require("sharp");
const { createCanvas } = require("canvas");

const profileDir = path.join(__dirname, "../uploads/profile");

const authController = {
  getImage: async (req, res) => {
    const { id } = req.params;
    const { quality, format, thumb } = req.query;

    try {
      // Check if the user exists
      const result = await pool.query(
        "SELECT id FROM users_info WHERE id = $1",
        [id]
      );
      if (result.rowCount === 0) {
        return res.status(404).json({ error: "User not found" });
      }

      // Look for any image file that starts with the userId
      const files = fs.existsSync(profileDir) ? fs.readdirSync(profileDir) : [];
      const file = files.find((f) => f.startsWith(id));

      if (file) {
        const imagePath = path.join(profileDir, file);
        let image = sharp(imagePath);

        // Format conversion
        let contentType = "image/jpeg";
        if (format) {
          switch (format.toLowerCase()) {
            case "png":
              image = image.png();
              contentType = "image/png";
              break;
            case "webp":
              image = image.webp();
              contentType = "image/webp";
              break;
            case "gif":
              image = image.gif();
              contentType = "image/gif";
              break;
            case "bmp":
              image = image.bmp();
              contentType = "image/bmp";
              break;
            case "tiff":
            case "tif":
              image = image.tiff();
              contentType = "image/tiff";
              break;
            default:
              image = image.jpeg();
          }
        }

        // Resize thumbnail
        if (thumb) {
          image = image.resize(100);
        }

        // Quality control (for jpeg)
        if (quality) {
          const q = parseInt(quality);
          if (!isNaN(q)) image = image.jpeg({ quality: q });
        }

        res.set("Content-Type", contentType);
        return image.pipe(res);
      }

      // ?fallback=none: say "no photo" instead of drawing a placeholder, so a
      // page can show its own (for example the header's initials).
      if (req.query.fallback === "none") {
        return res.status(404).json({ error: "No profile photo" });
      }

      // Fallback: Generate placeholder image with "User"
      const canvas = createCanvas(200, 200);
      const ctx = canvas.getContext("2d");

      ctx.fillStyle = "#cccccc"; // background
      ctx.fillRect(0, 0, 200, 200);
      ctx.fillStyle = "#000000"; // text
      ctx.font = "bold 50px Arial";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText("User", 100, 100);

      const buffer = canvas.toBuffer("image/png");
      res.set("Content-Type", "image/png");
      return res.send(buffer);
    } catch (error) {
      console.error("Error in getImage:", error);
      return res.status(500).json({ error: "Failed to load profile image" });
    }
  },
};

module.exports = authController;
