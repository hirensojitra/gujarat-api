const express = require("express")
const router = express.Router()

const villageController = require("../controller/village.controller")
const requireAdmin = require("../middleware/requireAdmin");

router.get("/", villageController.getAll)
router.get("/taluka/:id", villageController.getByTalukaId)
router.get("/deleted", villageController.getDeletedAll)
router.get("/deleted-by-taluka/:id", villageController.getDeletedByTalukaId)
router.get("/:id", villageController.getById)
router.post("/", requireAdmin, villageController.create)
router.put("/:id", requireAdmin, villageController.update)
router.put("/delete/:id", requireAdmin, villageController.delete)
router.put("/restore/:id", requireAdmin, villageController.restore)
router.get('/deleted/:id',villageController.deletedLength)

module.exports = router