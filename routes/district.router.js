const express = require("express")
const router = express.Router()

const districtController = require("../controller/district.controller")
const requireAdmin = require("../middleware/requireAdmin");

router.get("/", districtController.getAll)
router.get("/deleted/", districtController.getDeletedAll)
router.get("/:id", districtController.getById)
router.post("/", requireAdmin, districtController.create)
router.put("/:id", requireAdmin, districtController.update)
router.delete("/:id", requireAdmin, districtController.delete)
router.delete("/restore/:id", requireAdmin, districtController.restore)
router.get("/deleted/count", districtController.deletedLength)

module.exports = router