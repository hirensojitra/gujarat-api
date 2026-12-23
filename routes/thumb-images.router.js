const express = require("express");
const requireAdmin = require("../middleware/requireAdmin");
const router = express.Router();

const imagesController = require("../controller/thumb-images.controller");

router.post("/upload", requireAdmin, imagesController.putImage);
router.get("/:id?", imagesController.getImages);
router.put("/:id", requireAdmin, imagesController.updateImage);
router.delete("/:id", requireAdmin, imagesController.deleteImages);

module.exports = router;
