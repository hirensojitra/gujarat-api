const express = require('express');
const requireAdmin = require("../middleware/requireAdmin");
const router = express.Router();
const imgController = require('../controller/img.controller');

router.post('/folders', requireAdmin, imgController.createFolder);
router.get('/folders', imgController.getFolders);
router.put('/folders/:folderId/rename', requireAdmin, imgController.renameFolder);
router.post('/folders/:folderId/images', requireAdmin, imgController.uploadImage);
router.get('/folders/:folderId/images', imgController.getImagesInFolder);
router.delete('/folders/:folderId/images/:imageId', requireAdmin, imgController.deleteImage);
router.get('/uploads/:imageId', imgController.getImageData);
router.delete('/folders/:folderId', requireAdmin, imgController.deleteFolder);
router.post('/folders/:folderId/images/:imageId/refresh', requireAdmin, imgController.refreshImage);
router.get('/folders/count', imgController.getTotalFolderCount);
router.get('/folders/:folderId/images/count', imgController.getTotalImageCountInFolder);
module.exports = router;
