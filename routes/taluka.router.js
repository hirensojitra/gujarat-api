const express = require("express")
const router = express.Router()

const talukaController = require("../controller/taluka.controller")
const requireAdmin = require("../middleware/requireAdmin");

router.get("/", talukaController.getAll)
router.get("/district/:id", talukaController.getByDistrictId)
router.get("/deleted", talukaController.getDeletedAll)
router.get("/deleted-by-district/:id", talukaController.getDeletedByDistrictId)
router.get("/:id", talukaController.getById)
router.post("/", requireAdmin, talukaController.create)
router.put("/:id", requireAdmin, talukaController.update)
router.put("/delete/:id", requireAdmin, talukaController.delete)
router.put("/restore/:id", requireAdmin, talukaController.restore)
router.get('/deleted/:id',talukaController.deletedLength)

module.exports = router