const express = require('express');
const router = express.Router();
const { getMessages, sendMessage, markMessagesRead } = require('../controllers/messageController');
const { protect } = require('../middleware/auth');

router.route('/:queryId')
  .get(protect, getMessages)
  .post(protect, sendMessage);

router.patch('/:queryId/read', protect, markMessagesRead);

module.exports = router;
