const express = require("express");
const requireAdmin = require("../middleware/requireAdmin");
const router = express.Router();
const electionPostController = require("../controller/election-post-detail.controller");

router.get("/", electionPostController.getAllData);
router.put("/update/", requireAdmin, electionPostController.updateData);
router.get("/get/:id", electionPostController.getDataById);
router.delete("/soft-delete/:id", requireAdmin, electionPostController.softDeleteData);
router.delete("/recover/:id", requireAdmin, electionPostController.recoverData);
router.delete("/hard-delete/:id", requireAdmin, electionPostController.hardDeleteData);
router.get("/soft-deleted/", requireAdmin, electionPostController.getAllSoftDeletedData);
router.get("/post-length/", electionPostController.getPostLength);
router.get("/post-deleted-length/", electionPostController.getDeletedPostLength);
router.get("/download-counter/:id", electionPostController.getDownloadCounter);
router.get("/update-download-counter/:id", electionPostController.updateDownloadCounter);
router.post('/:postId/thumbnail', requireAdmin, electionPostController.uploadThumbnail);
router.post('/', requireAdmin, electionPostController.addPost);

module.exports = router;
