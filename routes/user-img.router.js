const express = require('express');
const router = express.Router();
const userImgController = require('../controller/user-img.controller');
const { requireUser } = require('../graphql/controllers/request-user');

// Everything here needs a signed-in user: who they are comes from the
// session, never from a user id in the request. Only the picture itself
// (/uploads/:imageId) is public, because posters show it.
router.get('/uploads/:imageId', userImgController.getImageData);

router.use(requireUser);
router.get('/folders/count', userImgController.getTotalFolderCount);
router.get('/folders', userImgController.getFolders);
router.post('/folders', userImgController.createFolder);
router.put('/folders/:folderId/rename', userImgController.renameFolder);
router.delete('/folders/:folderId', userImgController.deleteFolder);
router.get('/folders/:folderId/images/count', userImgController.getTotalImageCountInFolder);
router.get('/folders/:folderId/images', userImgController.getImagesInFolder);
router.post('/folders/:folderId/images', userImgController.uploadImage);
router.delete('/folders/:folderId/images/:imageId', userImgController.deleteImage);
router.post('/folders/:folderId/images/:imageId/refresh', userImgController.refreshImage);

module.exports = router;
