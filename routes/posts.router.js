const express = require("express");
const requireAdmin = require("../middleware/requireAdmin");
const router = express.Router();
const postController = require("../controller/posts.controller");

router.get("/", postController.getAllData);
router.put("/update/", requireAdmin, postController.updateData);
router.get("/get/:id", postController.getDataById);
router.delete("/soft-delete/:id", requireAdmin, postController.softDeleteData);
router.delete("/hard-delete/:id", requireAdmin, postController.hardDeleteData);
router.get("/soft-deleted/", requireAdmin, postController.getAllSoftDeletedData);
router.get("/post-length/", postController.getPostLength);
router.get("/post-deleted-length/", postController.getDeletedPostLength);
router.post('/', requireAdmin, postController.addPost);

module.exports = router;
