const express = require("express");
const requireAdmin = require("../middleware/requireAdmin");
const router = express.Router();

const imagesController = require("../controller/images.controller");

router.post("/", requireAdmin, imagesController.putImage);
router.get("/", imagesController.getImages);
router.delete("/", requireAdmin, imagesController.deleteImages);

module.exports = router;
