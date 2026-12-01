const express = require('express');
const router = express.Router();
const {
  getQueries,
  getQuery,
  createQuery,
  editQuery,
  cancelQuery,
  reopenQuery,
  closeQuery,
  addAttachment,
  reportIssue,
  acceptJobWithLock,
  updateStatus,
  addWorkLog,
  resolveQuery,
  confirmQuery
} = require('../controllers/queryController');
const { protect, authorize } = require('../middleware/auth');

router.route('/')
  .get(protect, getQueries)
  .post(protect, createQuery);

router.route('/:id')
  .get(protect, getQuery)
  .patch(protect, editQuery);

// Concurrency row-level lock endpoint for Experts & Engineers
router.post('/:id/accept', protect, authorize('EXPERT', 'ENGINEER', 'ADMIN'), acceptJobWithLock);

router.patch('/:id/status', protect, updateStatus);
router.post('/:id/work-logs', protect, addWorkLog);
router.post('/:id/attachments', protect, addAttachment);
router.post('/:id/cancel', protect, cancelQuery);
router.post('/:id/reopen', protect, reopenQuery);
router.post('/:id/close', protect, closeQuery);
router.post('/:id/report', protect, reportIssue);
router.post('/:id/resolve', protect, authorize('EXPERT', 'ENGINEER', 'ADMIN'), resolveQuery);
router.post('/:id/confirm', protect, authorize('CLIENT', 'ADMIN'), confirmQuery);

module.exports = router;
