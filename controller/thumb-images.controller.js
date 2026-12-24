const express = require("express");
const router = express.Router();
const multer = require("multer");
const fs = require("fs");
const path = require("path");
const sharp = require("sharp");

// Configure storage
const storage = multer.diskStorage({
  destination: function (req, file, cb) {
    const thumbDir = path.join(__dirname, "../uploads/thumb");
    if (!fs.existsSync(thumbDir)) {
      fs.mkdirSync(thumbDir, { recursive: true });
    }
    cb(null, thumbDir);
  },
  filename: function (req, file, cb) {
    const uniqueSuffix = Date.now() + "-" + Math.round(Math.random() * 1e9);
    cb(
      null,
      file.fieldname + "-" + uniqueSuffix + path.extname(file.originalname)
    );
  },
});

const upload = multer({
  storage: storage,
  limits: { fileSize: 5 * 1024 * 1024 }, // 5MB limit
  fileFilter: (req, file, cb) => {
    if (file.mimetype.startsWith("image/")) {
      cb(null, true);
    } else {
      cb(new Error("Only image files are allowed!"), false);
    }
  },
});

/** A thumbnail file name such as "abc123.jpg": no folders, image types only. */
const THUMB_NAME = /^[A-Za-z0-9_-]{1,100}\.(jpe?g|png|webp)$/i;

/** Widths a list may ask for with ?w=. */
const PREVIEW_WIDTHS = new Set(["320", "480"]);

// Controller functions
const imagesController = {
  // Upload new thumbnail
  putImage: [
    upload.single("thumbnail"),
    (req, res) => {
      try {
        if (!req.file) {
          return res.status(400).json({ error: "No file uploaded" });
        }

        const thumbDir = path.join(__dirname, "../uploads/thumb");
        // The file is named after its post, e.g. "abc123.jpg": no folders, no other types.
        const originalFilename = String(req.file.originalname || "");
        if (!THUMB_NAME.test(originalFilename)) {
          fs.unlink(req.file.path, () => {});
          return res.status(400).json({ error: "File name must be <post id>.jpg, .png or .webp" });
        }
        const newFilePath = path.join(thumbDir, originalFilename);

        // Rename the uploaded file to maintain original filename
        fs.renameSync(req.file.path, newFilePath);
        res.status(201).json({
          message: "Thumbnail uploaded successfully",
          filename: originalFilename, // Preserve original filename
          path: `/thumb/${originalFilename}`,
        });
      } catch (error) {
        console.error("Thumbnail upload error:", error);
        res.status(500).json({ error: "Failed to upload thumbnail" });
      }
    },
  ],

  // Get thumbnail(s)
  getImages: async (req, res) => {
    const { id } = req.params; // Get image ID from URL
    const { quality, format, thumb, progressive } = req.query;

    try {
      if (!/^[A-Za-z0-9_-]{1,100}$/.test(String(id || ""))) {
        return res.status(404).json({ error: "Thumbnail not found" });
      }
      const thumbDir = path.join(__dirname, "../uploads/thumb");
      // Construct the full image path
      const imagePath = path.join(thumbDir, `${id}.jpg`); // Ensure the correct file extension

      if (!fs.existsSync(imagePath)) {
        return res.status(404).json({ error: "Thumbnail not found" });
      }

      // A small preview for lists (?w=320 or ?w=480). Browsers keep it for a day,
      // then ask again; an unchanged file is answered with 304 and no picture.
      // Requests without w are not cached, so an admin sees a new thumbnail at once.
      if (PREVIEW_WIDTHS.has(req.query.w)) {
        const { mtimeMs, size } = await fs.promises.stat(imagePath);
        res.set("Cache-Control", "public, max-age=86400, stale-while-revalidate=604800");
        res.set("ETag", `"${req.query.w}-${Math.round(mtimeMs)}-${size}"`);
        if (req.fresh) return res.status(304).end();
        const preview = await sharp(imagePath)
          .resize({ width: Number(req.query.w), withoutEnlargement: true })
          .webp({ quality: 78 })
          .toBuffer();
        return res.type("image/webp").send(preview);
      }

      // Load the image using Sharp
      let image = sharp(imagePath);

      // Apply quality setting if specified
      if (quality) {
        const parsedQuality = parseInt(quality);
        if (!isNaN(parsedQuality)) {
          image = image.jpeg({ quality: parsedQuality });
        }
      }

      // Handle format conversion (defaults to JPEG if not specified)
      let outputFormat = "jpeg"; // Default to JPEG
      if (format) {
        switch (format.toLowerCase()) {
          case "png":
            image = image.png({ quality: 50, progressive: true });
            outputFormat = "png";
            break;
          case "webp":
            image = image.webp();
            outputFormat = "webp";
            break;
          case "gif":
            image = image.gif();
            outputFormat = "gif";
            break;
          case "bmp":
            image = image.bmp();
            outputFormat = "bmp";
            break;
          case "jpeg":
          case "jpg":
          default:
            image = image.jpeg({
              quality: quality ? parseInt(quality) : 80,
              progressive: true,
            });
            outputFormat = "jpeg";
        }
      }

      // Generate a thumbnail if requested
      if (thumb == 1) {
        image = image.resize(100); // Resize to a 100px thumbnail
      }

      // Set the content type for the response
      res.set("Content-Type", `image/${outputFormat}`);

      // Send the processed image
      image.pipe(res);
    } catch (error) {
      console.error("Error fetching image:", error);
      res.removeHeader("Cache-Control");
      res.removeHeader("ETag");
      res.status(500).json({ error: "Error fetching image" });
    }
  },

  // Delete thumbnail
  deleteImages: (req, res) => {
    if (!req.query.filename) {
      return res.status(400).json({ error: "Filename parameter required" });
    }
    if (!THUMB_NAME.test(String(req.query.filename))) {
      return res.status(400).json({ error: "Invalid thumbnail file name" });
    }

    const filePath = path.join(
      __dirname,
      "../uploads/thumb",
      req.query.filename
    );

    if (fs.existsSync(filePath)) {
      fs.unlink(filePath, (err) => {
        if (err) {
          return res.status(500).json({ error: "Failed to delete thumbnail" });
        }
        res.json({ message: "Thumbnail deleted successfully" });
      });
    } else {
      res.status(404).json({ error: "Thumbnail not found" });
    }
  },

  // Update thumbnail
  updateImage: [
    upload.single("thumbnail"),
    (req, res) => {
      try {
        if (!req.params.id) {
          return res.status(400).json({ error: "Thumbnail ID required" });
        }
        if (!req.file) {
          return res.status(400).json({ error: "No file uploaded" });
        }
        if (!THUMB_NAME.test(String(req.params.id))) {
          fs.unlink(req.file.path, () => {});
          return res.status(400).json({ error: "Invalid thumbnail file name" });
        }

        const thumbDir = path.join(__dirname, "../uploads/thumb");
        const oldFilePath = path.join(thumbDir, req.params.id);
        const newFilePath = path.join(thumbDir, req.params.id);

        // Remove old file only if it exists
        if (fs.existsSync(oldFilePath)) {
          fs.unlinkSync(oldFilePath);
        }

        // Rename uploaded file to match original filename
        fs.renameSync(req.file.path, newFilePath);

        res.json({
          message: "Thumbnail updated successfully",
          filename: req.params.id, // Keep the original filename
          path: `/thumb/${req.params.id}`,
        });
      } catch (error) {
        console.error("Thumbnail update error:", error);
        res.status(500).json({ error: "Failed to update thumbnail" });
      }
    },
  ],
};

module.exports = imagesController;
