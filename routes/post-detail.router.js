const express = require("express");
const requireAdmin = require("../middleware/requireAdmin");
const router = express.Router();
const postController = require("../controller/post-detail.controller");

router.get("/", postController.getAllData);
router.put("/update/", requireAdmin, postController.updateData);
router.get("/get/:id", postController.getDataById);
router.delete("/soft-delete/:id", requireAdmin, postController.softDeleteData);
router.delete("/recover/:id", requireAdmin, postController.recoverData);
router.delete("/hard-delete/:id", requireAdmin, postController.hardDeleteData);
router.get("/soft-deleted/", requireAdmin, postController.getAllSoftDeletedData);
router.get("/post-length/", postController.getPostLength);
router.get("/post-deleted-length/", postController.getDeletedPostLength);
router.get("/download-counter/:id", postController.getDownloadCounter);
router.get("/update-download-counter/:id", postController.updateDownloadCounter);
router.post('/', requireAdmin, postController.addPost);
const funnel = require("../controller/poster-funnel.controller");
router.post("/funnel/:id", funnel.count);
router.get("/funnel", requireAdmin, funnel.all);
router.get("/funnel/:id", requireAdmin, funnel.get);

module.exports = router;
