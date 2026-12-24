const express = require('express');
const router = express.Router();
const userImgController = require('../controller/user-img.controller');
const { requireUser } = require('../graphql/controllers/request-user');

// The older "Images" page used these routes; it was retired in favour of the
// Image Manager. They now run the same code and rules as /user-img: the
// signed-in user from the session, folder access as in the Image Manager.
//
// Picture links (/img/uploads/:imageId) stay public: published posters and
// the site's share previews use them. Old links keep their meaning:
// ?quality= without a format gives a JPEG, and ?thumb=1 / ?thumb=true a
// 100 px thumbnail.
function oldPictureOptions(req, res, next) {
  const q = req.query;
  if (q.quality && !q.format) q.format = 'jpeg';
  if (q.thumb !== undefined && !/^(small|medium|large|custom:\d+x\d+)$/i.test(String(q.thumb))) q.thumb = 'small';
  next();
}
router.get('/uploads/:imageId', oldPictureOptions, userImgController.getImageData);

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
