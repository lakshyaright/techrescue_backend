const db = require('../config/db');

function sanitizeAttachmentUrl(url) {
  if (!url || typeof url !== 'string') return null;
  if (url.length > 4 * 1024 * 1024) return null;
  if (
    url.startsWith('data:image/') ||
    url.startsWith('data:application/pdf') ||
    url.startsWith('data:text/plain') ||
    url.startsWith('https://')
  ) {
    return url;
  }
  return null;
}

async function verifyTicketAccess(queryId, user) {
  const res = await db.query(
    'SELECT id, ticket_number, client_id, assigned_expert_id, assigned_engineer_id, status FROM queries WHERE id = $1',
    [queryId]
  );
  if (res.rows.length === 0) return { error: 'Ticket not found', status: 404 };
  const ticket = res.rows[0];
  if (user.role === 'CLIENT' && ticket.client_id !== user.id) {
    return { error: 'Not authorized to access messages for this ticket', status: 403 };
  }
  return { ticket };
}

// @desc    Get messages for a query (clients never see internal notes)
// @route   GET /api/v1/messages/:queryId
exports.getMessages = async (req, res, next) => {
  try {
    const access = await verifyTicketAccess(req.params.queryId, req.user);
    if (access.error) {
      return res.status(access.status).json({ success: false, error: access.error });
    }

    let sql = `
      SELECT m.*, u.name as sender_name, u.role as sender_role
      FROM chat_messages m
      JOIN users u ON m.sender_id = u.id
      WHERE m.query_id = $1
    `;

    if (req.user.role === 'CLIENT') {
      sql += ' AND COALESCE(m.is_internal_note, false) = false';
    }

    sql += ' ORDER BY m.created_at ASC';

    const result = await db.query(sql, [req.params.queryId]);
    res.status(200).json({ success: true, count: result.rows.length, data: result.rows });
  } catch (err) {
    next(err);
  }
};

// @desc    Post a new chat message (with optional attachment & internal note flag for specialists)
// @route   POST /api/v1/messages/:queryId
exports.sendMessage = async (req, res, next) => {
  try {
    const access = await verifyTicketAccess(req.params.queryId, req.user);
    if (access.error) {
      return res.status(access.status).json({ success: false, error: access.error });
    }

    const { message, attachmentName, attachmentUrl, isInternalNote } = req.body;
    const trimmedMessage = (message || '').trim();

    if (!trimmedMessage && !attachmentName) {
      return res.status(400).json({ success: false, error: 'Message text or attachment is required.' });
    }

    // Internal notes are strictly restricted to engineers, experts, and admins
    const allowInternal = req.user.role !== 'CLIENT' && Boolean(isInternalNote);
    const safeAttachmentUrl = sanitizeAttachmentUrl(attachmentUrl);
    const msgId = `msg-${Date.now()}-${Math.floor(Math.random() * 1000)}`;

    const insertText = `
      INSERT INTO chat_messages (
        id, query_id, sender_id, message, attachment_name, attachment_url,
        is_internal_note, is_system, is_read, created_at
      )
      VALUES ($1, $2, $3, $4, $5, $6, $7, false, false, NOW())
      RETURNING *
    `;

    const result = await db.query(insertText, [
      msgId,
      req.params.queryId,
      req.user.id,
      trimmedMessage || `Attached file: ${attachmentName}`,
      attachmentName ? String(attachmentName).slice(0, 255) : null,
      safeAttachmentUrl,
      allowInternal
    ]);

    const saved = {
      ...result.rows[0],
      sender_name: req.user.name || 'User',
      sender_role: req.user.role
    };

    await db.query('UPDATE queries SET updated_at = NOW() WHERE id = $1', [req.params.queryId]);

    // Log external replies in the ticket activity timeline
    if (!allowInternal) {
      try {
        const actionLabel = req.user.role === 'CLIENT' ? 'Client Replied' : 'Engineer Replied';
        const summary =
          trimmedMessage.length > 100 ? `${trimmedMessage.slice(0, 100)}...` : trimmedMessage || `Sent ${attachmentName}`;
        await db.query(
          `INSERT INTO activity_logs (id, query_id, ticket_number, user_id, user_name, user_role, action, details, activity_type, created_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'comment', NOW())`,
          [
            `act-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
            access.ticket.id,
            access.ticket.ticket_number,
            req.user.id,
            req.user.name || 'User',
            req.user.role,
            actionLabel,
            summary
          ]
        );
      } catch (_) {}
    }

    res.status(201).json({ success: true, data: saved });
  } catch (err) {
    next(err);
  }
};

// @desc    Mark incoming messages on a ticket as read
// @route   PATCH /api/v1/messages/:queryId/read
exports.markMessagesRead = async (req, res, next) => {
  try {
    const access = await verifyTicketAccess(req.params.queryId, req.user);
    if (access.error) {
      return res.status(access.status).json({ success: false, error: access.error });
    }

    await db.query(
      `UPDATE chat_messages
       SET is_read = true, read_at = NOW()
       WHERE query_id = $1 AND sender_id != $2 AND COALESCE(is_read, false) = false`,
      [req.params.queryId, req.user.id]
    );

    res.status(200).json({ success: true });
  } catch (err) {
    next(err);
  }
};
