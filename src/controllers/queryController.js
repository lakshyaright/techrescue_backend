const db = require('../config/db');

const VALID_PRIORITIES = ['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'];
const VALID_STATUSES = [
  'OPEN',
  'ASSIGNED',
  'IN_PROGRESS',
  'ON_HOLD',
  'UNDER_OBSERVATION',
  'TRAVELING',
  'ON_SITE',
  'WAITING_FOR_CLIENT',
  'RESOLVED',
  'CLIENT_CONFIRMED',
  'CLOSED',
  'CANCELLED'
];

const STATUS_LABELS = {
  OPEN: 'Open',
  ASSIGNED: 'Assigned',
  IN_PROGRESS: 'WIP (In Progress)',
  ON_HOLD: 'On Hold',
  UNDER_OBSERVATION: 'Under Observation',
  TRAVELING: 'En Route',
  ON_SITE: 'On-Site',
  WAITING_FOR_CLIENT: 'Pending for Client Confirmation',
  RESOLVED: 'Resolved',
  CLIENT_CONFIRMED: 'Client Confirmed',
  CLOSED: 'Closed',
  CANCELLED: 'Cancelled'
};

const PRIORITY_TO_IMPACT_URGENCY = {
  LOW: { impact: 'LOW', urgency: 'LOW', slaHours: 24 },
  MEDIUM: { impact: 'MEDIUM', urgency: 'MEDIUM', slaHours: 12 },
  HIGH: { impact: 'HIGH', urgency: 'HIGH', slaHours: 4 },
  CRITICAL: { impact: 'ENTERPRISE', urgency: 'EMERGENCY', slaHours: 2 }
};

function sanitizeDataUrl(url) {
  if (!url || typeof url !== 'string') return null;
  // Allow only safe image/pdf/text data URLs or https URLs, capped to 4MB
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

function canAccessTicket(ticket, user) {
  if (!user) return false;
  if (user.role === 'ADMIN') return true;
  if (user.role === 'CLIENT') return ticket.client_id === user.id;
  // Experts & Engineers can view open queue tickets or tickets assigned to them
  return (
    ticket.status === 'OPEN' ||
    ticket.assigned_expert_id === user.id ||
    ticket.assigned_engineer_id === user.id
  );
}

async function logActivity(queryId, ticketNumber, user, action, details, activityType = 'comment') {
  try {
    await db.query(
      `INSERT INTO activity_logs (id, query_id, ticket_number, user_id, user_name, user_role, action, details, activity_type, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, NOW())`,
      [
        `act-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
        queryId,
        ticketNumber || null,
        user?.id || null,
        user?.name || 'System',
        user?.role || 'ADMIN',
        action,
        details,
        activityType
      ]
    );
  } catch (err) {
    console.warn('[logActivity] Non-fatal warning:', err.message);
  }
}

async function postSystemMessage(queryId, user, message) {
  if (!user?.id) return;
  try {
    await db.query(
      `INSERT INTO chat_messages (id, query_id, sender_id, message, is_system, is_internal_note, is_read, created_at)
       VALUES ($1, $2, $3, $4, true, false, true, NOW())`,
      [`msg-sys-${Date.now()}-${Math.floor(Math.random() * 1000)}`, queryId, user.id, message]
    );
  } catch (err) {
    console.warn('[postSystemMessage] Non-fatal warning:', err.message);
  }
}

const TICKET_SELECT_SQL = `
  SELECT q.*,
         c.name AS client_name,
         c.company AS company,
         c.email AS client_email,
         c.phone AS client_phone,
         e.name AS assigned_expert_name,
         e.hourly_rate AS assigned_expert_rate,
         eng.name AS assigned_engineer_name,
         eng.location AS assigned_engineer_location,
         r.name AS resolved_by_name
  FROM queries q
  LEFT JOIN users c ON q.client_id = c.id
  LEFT JOIN users e ON q.assigned_expert_id = e.id
  LEFT JOIN users eng ON q.assigned_engineer_id = eng.id
  LEFT JOIN users r ON q.resolved_by = r.id
`;

// @desc    Get queries / tickets (strictly scoped by authenticated user role)
// @route   GET /api/v1/queries
exports.getQueries = async (req, res, next) => {
  try {
    const { status, priority, category } = req.query;
    let queryText = `${TICKET_SELECT_SQL} WHERE 1=1`;
    const params = [];

    // Strict Client Isolation: Clients can ONLY see tickets they raised
    if (req.user.role === 'CLIENT') {
      params.push(req.user.id);
      queryText += ` AND q.client_id = $${params.length}`;
    }

    if (status) {
      params.push(status);
      queryText += ` AND q.status = $${params.length}`;
    }

    if (priority) {
      params.push(priority);
      queryText += ` AND q.priority = $${params.length}`;
    }

    if (category) {
      params.push(category);
      queryText += ` AND q.category = $${params.length}`;
    }

    queryText += ' ORDER BY q.created_at DESC';

    const result = await db.query(queryText, params);
    const tickets = result.rows;

    if (tickets.length > 0) {
      const ids = tickets.map((t) => t.id);

      const [logsRes, attRes] = await Promise.all([
        db.query(
          `SELECT wl.*, u.name AS author_name, u.role AS author_role
           FROM work_logs wl
           LEFT JOIN users u ON wl.author_id = u.id
           WHERE wl.query_id = ANY($1::varchar[])
           ORDER BY wl.created_at DESC`,
          [ids]
        ),
        db.query(
          `SELECT id, query_id, file_name, file_size, file_type, uploaded_by, uploaded_by_name, created_at
           FROM ticket_attachments
           WHERE query_id = ANY($1::varchar[])
           ORDER BY created_at DESC`,
          [ids]
        )
      ]);

      const logsByQuery = {};
      for (const wl of logsRes.rows) {
        if (!logsByQuery[wl.query_id]) logsByQuery[wl.query_id] = [];
        logsByQuery[wl.query_id].push(wl);
      }

      const attByQuery = {};
      for (const att of attRes.rows) {
        if (!attByQuery[att.query_id]) attByQuery[att.query_id] = [];
        attByQuery[att.query_id].push(att);
      }

      for (const t of tickets) {
        t.workLogs = logsByQuery[t.id] || [];
        t.attachments = attByQuery[t.id] || [];
      }
    }

    res.status(200).json({ success: true, count: tickets.length, data: tickets });
  } catch (err) {
    next(err);
  }
};

// @desc    Get single query by ID (with ownership verification)
// @route   GET /api/v1/queries/:id
exports.getQuery = async (req, res, next) => {
  try {
    const result = await db.query(`${TICKET_SELECT_SQL} WHERE q.id = $1`, [req.params.id]);
    if (result.rows.length === 0) {
      return res.status(404).json({ success: false, error: 'Query ticket not found' });
    }

    const ticket = result.rows[0];
    if (!canAccessTicket(ticket, req.user)) {
      return res.status(403).json({
        success: false,
        error: 'You are not authorized to view this ticket.'
      });
    }

    const [logs, attachments] = await Promise.all([
      db.query(
        `SELECT wl.*, u.name as author_name, u.role as author_role 
         FROM work_logs wl 
         LEFT JOIN users u ON wl.author_id = u.id 
         WHERE wl.query_id = $1 
         ORDER BY wl.created_at DESC`,
        [ticket.id]
      ),
      db.query(
        `SELECT * FROM ticket_attachments WHERE query_id = $1 ORDER BY created_at DESC`,
        [ticket.id]
      )
    ]);

    ticket.workLogs = logs.rows;
    ticket.attachments = attachments.rows;

    res.status(200).json({ success: true, data: ticket });
  } catch (err) {
    next(err);
  }
};

// @desc    Create new query ticket (Supports INC and SER, location & attachments)
// @route   POST /api/v1/queries
exports.createQuery = async (req, res, next) => {
  try {
    const {
      title,
      category,
      subcategory,
      impact,
      urgency,
      shortDescription,
      detailedDescription,
      location,
      environment,
      assignmentGroup,
      estimatedCost,
      ticketType,
      requestType,
      attachments
    } = req.body;

    if (!title || !title.trim() || !detailedDescription || !detailedDescription.trim()) {
      return res.status(400).json({
        success: false,
        error: 'Subject and description are required to raise a ticket.'
      });
    }

    // Compute priority
    let priority = 'MEDIUM';
    if (impact === 'ENTERPRISE' || urgency === 'EMERGENCY') priority = 'CRITICAL';
    else if (impact === 'HIGH' || urgency === 'HIGH') priority = 'HIGH';
    else if (impact === 'LOW' && urgency === 'LOW') priority = 'LOW';

    // Compute SLA target
    const isServiceRequest = ticketType === 'SER' || requestType === 'SER';
    const slaHours = isServiceRequest
      ? 24
      : priority === 'CRITICAL'
      ? 2
      : priority === 'HIGH'
      ? 4
      : priority === 'MEDIUM'
      ? 12
      : 24;
    const slaDeadline = new Date(Date.now() + slaHours * 3600000);

    const ticketId = `tkt-${Date.now()}`;
    const datePrefix = new Date().toISOString().slice(0, 10).replace(/-/g, '');
    const prefix = isServiceRequest ? 'SER' : 'INC';
    const ticketNumber = `${prefix}-${datePrefix}-${Math.floor(1000 + Math.random() * 9000)}`;

    const insertText = `
      INSERT INTO queries (
        id, ticket_number, title, category, subcategory, impact, urgency, priority, status,
        client_id, short_description, detailed_description, location, environment, assignment_group,
        estimated_cost, is_escrow_funded, sla_deadline
      ) VALUES (
        $1, $2, $3, $4, $5, $6, $7, $8, 'OPEN',
        $9, $10, $11, $12, $13, $14,
        $15, true, $16
      ) RETURNING *
    `;

    const result = await db.query(insertText, [
      ticketId,
      ticketNumber,
      title.trim(),
      category,
      subcategory || '',
      impact || 'MEDIUM',
      urgency || 'MEDIUM',
      priority,
      req.user.id,
      (shortDescription || title).trim(),
      detailedDescription.trim(),
      location ? String(location).trim() : null,
      environment || 'Corporate Office LAN',
      assignmentGroup || 'Core Networking',
      estimatedCost || (isServiceRequest ? 2500.0 : 3500.0),
      slaDeadline
    ]);

    const createdTicket = result.rows[0];
    const savedAttachments = [];

    if (Array.isArray(attachments) && attachments.length > 0) {
      for (let i = 0; i < Math.min(attachments.length, 10); i++) {
        const att = attachments[i];
        if (!att || !att.name) continue;
        const attId = `att-${Date.now()}-${i}`;
        const safeUrl = sanitizeDataUrl(att.url);
        const attRes = await db.query(
          `INSERT INTO ticket_attachments (id, query_id, file_name, file_size, file_type, file_url, uploaded_by, uploaded_by_name)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
           RETURNING *`,
          [
            attId,
            ticketId,
            String(att.name).slice(0, 255),
            att.size ? String(att.size).slice(0, 50) : null,
            att.type ? String(att.type).slice(0, 120) : null,
            safeUrl,
            req.user.id,
            req.user.name || 'Client'
          ]
        );
        savedAttachments.push(attRes.rows[0]);
      }
    }

    await logActivity(
      ticketId,
      ticketNumber,
      req.user,
      'Ticket Created',
      `Ticket submitted by ${req.user.name || 'Client'}.`,
      'status_change'
    );
    await postSystemMessage(
      ticketId,
      req.user,
      `Ticket ${ticketNumber} created by ${req.user.name || 'Client'}.`
    );

    createdTicket.attachments = savedAttachments;
    createdTicket.workLogs = [];

    res.status(201).json({ success: true, data: createdTicket });
  } catch (err) {
    next(err);
  }
};

// @desc    Edit ticket details (before work starts) or request priority change
// @route   PATCH /api/v1/queries/:id
exports.editQuery = async (req, res, next) => {
  try {
    const existingRes = await db.query('SELECT * FROM queries WHERE id = $1', [req.params.id]);
    if (existingRes.rows.length === 0) {
      return res.status(404).json({ success: false, error: 'Ticket not found' });
    }
    const ticket = existingRes.rows[0];

    if (req.user.role === 'CLIENT' && ticket.client_id !== req.user.id) {
      return res.status(403).json({ success: false, error: 'Not authorized to modify this ticket' });
    }

    const { title, shortDescription, detailedDescription, location, category, subcategory, priority } = req.body;
    const isEditingCoreFields =
      title !== undefined ||
      shortDescription !== undefined ||
      detailedDescription !== undefined ||
      location !== undefined ||
      category !== undefined ||
      subcategory !== undefined;

    if (isEditingCoreFields && req.user.role === 'CLIENT' && ticket.status !== 'OPEN') {
      return res.status(400).json({
        success: false,
        error: 'Issue details can only be edited before work starts (while ticket is OPEN).'
      });
    }

    if (['CLOSED', 'CANCELLED'].includes(ticket.status)) {
      return res.status(400).json({
        success: false,
        error: 'Closed or cancelled tickets cannot be modified. Reopen the ticket first.'
      });
    }

    let nextPriority = ticket.priority;
    let nextImpact = ticket.impact;
    let nextUrgency = ticket.urgency;
    let nextSla = ticket.sla_deadline;

    if (priority && VALID_PRIORITIES.includes(priority) && priority !== ticket.priority) {
      nextPriority = priority;
      const mapped = PRIORITY_TO_IMPACT_URGENCY[priority];
      nextImpact = mapped.impact;
      nextUrgency = mapped.urgency;
      nextSla = new Date(Date.now() + mapped.slaHours * 3600000);
    }

    const updatedRes = await db.query(
      `UPDATE queries
       SET title = $1,
           short_description = $2,
           detailed_description = $3,
           location = $4,
           category = $5,
           subcategory = $6,
           priority = $7,
           impact = $8,
           urgency = $9,
           sla_deadline = $10,
           updated_at = NOW()
       WHERE id = $11
       RETURNING *`,
      [
        title !== undefined && String(title).trim() ? String(title).trim() : ticket.title,
        shortDescription !== undefined && String(shortDescription).trim()
          ? String(shortDescription).trim()
          : title !== undefined && String(title).trim()
          ? String(title).trim()
          : ticket.short_description,
        detailedDescription !== undefined && String(detailedDescription).trim()
          ? String(detailedDescription).trim()
          : ticket.detailed_description,
        location !== undefined ? (String(location).trim() || null) : ticket.location,
        category || ticket.category,
        subcategory !== undefined ? subcategory : ticket.subcategory,
        nextPriority,
        nextImpact,
        nextUrgency,
        nextSla,
        ticket.id
      ]
    );

    if (priority && priority !== ticket.priority) {
      await logActivity(
        ticket.id,
        ticket.ticket_number,
        req.user,
        'Priority Changed',
        `${ticket.priority} → ${priority} requested by ${req.user.name || 'User'}.`,
        'escalation'
      );
      await postSystemMessage(
        ticket.id,
        req.user,
        `Priority updated from ${ticket.priority} to ${priority} by ${req.user.name || 'User'}.`
      );
    }

    if (isEditingCoreFields) {
      await logActivity(
        ticket.id,
        ticket.ticket_number,
        req.user,
        'Ticket Updated',
        `Issue details updated by ${req.user.name || 'User'}.`,
        'comment'
      );
    }

    res.status(200).json({ success: true, data: updatedRes.rows[0] });
  } catch (err) {
    next(err);
  }
};

// @desc    Cancel ticket
// @route   POST /api/v1/queries/:id/cancel
exports.cancelQuery = async (req, res, next) => {
  try {
    const existingRes = await db.query('SELECT * FROM queries WHERE id = $1', [req.params.id]);
    if (existingRes.rows.length === 0) {
      return res.status(404).json({ success: false, error: 'Ticket not found' });
    }
    const ticket = existingRes.rows[0];

    if (req.user.role === 'CLIENT' && ticket.client_id !== req.user.id) {
      return res.status(403).json({ success: false, error: 'Not authorized to cancel this ticket' });
    }

    if (['CLOSED', 'CANCELLED'].includes(ticket.status)) {
      return res.status(400).json({ success: false, error: 'Ticket is already closed or cancelled.' });
    }

    const reason = req.body?.reason ? String(req.body.reason).trim() : 'Cancelled by client request.';

    const result = await db.query(
      `UPDATE queries
       SET status = 'CANCELLED', closed_at = NOW(), updated_at = NOW()
       WHERE id = $1
       RETURNING *`,
      [ticket.id]
    );

    await logActivity(
      ticket.id,
      ticket.ticket_number,
      req.user,
      'Ticket Cancelled',
      `${ticket.status} → CANCELLED. ${reason}`,
      'status_change'
    );
    await postSystemMessage(ticket.id, req.user, `Ticket cancelled by ${req.user.name || 'Client'}. ${reason}`);

    res.status(200).json({ success: true, data: result.rows[0] });
  } catch (err) {
    next(err);
  }
};

// @desc    Reopen ticket
// @route   POST /api/v1/queries/:id/reopen
exports.reopenQuery = async (req, res, next) => {
  try {
    const existingRes = await db.query('SELECT * FROM queries WHERE id = $1', [req.params.id]);
    if (existingRes.rows.length === 0) {
      return res.status(404).json({ success: false, error: 'Ticket not found' });
    }
    const ticket = existingRes.rows[0];

    if (req.user.role === 'CLIENT' && ticket.client_id !== req.user.id) {
      return res.status(403).json({ success: false, error: 'Not authorized to reopen this ticket' });
    }

    const nextStatus = ticket.assigned_expert_id || ticket.assigned_engineer_id ? 'IN_PROGRESS' : 'OPEN';
    const reason = req.body?.reason ? String(req.body.reason).trim() : 'Issue recurred and reopened by client.';

    const result = await db.query(
      `UPDATE queries
       SET status = $1, closed_at = NULL, updated_at = NOW()
       WHERE id = $2
       RETURNING *`,
      [nextStatus, ticket.id]
    );

    await logActivity(
      ticket.id,
      ticket.ticket_number,
      req.user,
      'Ticket Reopened',
      `${ticket.status} → ${nextStatus}. ${reason}`,
      'status_change'
    );
    await postSystemMessage(ticket.id, req.user, `Ticket reopened (${nextStatus}). ${reason}`);

    res.status(200).json({ success: true, data: result.rows[0] });
  } catch (err) {
    next(err);
  }
};

// @desc    Close ticket
// @route   POST /api/v1/queries/:id/close
exports.closeQuery = async (req, res, next) => {
  try {
    const existingRes = await db.query('SELECT * FROM queries WHERE id = $1', [req.params.id]);
    if (existingRes.rows.length === 0) {
      return res.status(404).json({ success: false, error: 'Ticket not found' });
    }
    const ticket = existingRes.rows[0];

    if (req.user.role === 'CLIENT' && ticket.client_id !== req.user.id) {
      return res.status(403).json({ success: false, error: 'Not authorized to close this ticket' });
    }

    const result = await db.query(
      `UPDATE queries
       SET status = 'CLOSED', closed_at = NOW(), updated_at = NOW()
       WHERE id = $1
       RETURNING *`,
      [ticket.id]
    );

    await logActivity(
      ticket.id,
      ticket.ticket_number,
      req.user,
      'Ticket Closed',
      `${ticket.status} → CLOSED by ${req.user.name || 'Client'}.`,
      'status_change'
    );
    await postSystemMessage(ticket.id, req.user, `Ticket marked as Closed by ${req.user.name || 'Client'}.`);

    res.status(200).json({ success: true, data: result.rows[0] });
  } catch (err) {
    next(err);
  }
};

// @desc    Upload / attach file to ticket
// @route   POST /api/v1/queries/:id/attachments
exports.addAttachment = async (req, res, next) => {
  try {
    const existingRes = await db.query('SELECT * FROM queries WHERE id = $1', [req.params.id]);
    if (existingRes.rows.length === 0) {
      return res.status(404).json({ success: false, error: 'Ticket not found' });
    }
    const ticket = existingRes.rows[0];

    if (!canAccessTicket(ticket, req.user)) {
      return res.status(403).json({ success: false, error: 'Not authorized to attach files to this ticket' });
    }

    const { name, size, type, url } = req.body;
    if (!name || !String(name).trim()) {
      return res.status(400).json({ success: false, error: 'Attachment file name is required.' });
    }

    const attId = `att-${Date.now()}-${Math.floor(Math.random() * 1000)}`;
    const safeUrl = sanitizeDataUrl(url);

    const result = await db.query(
      `INSERT INTO ticket_attachments (id, query_id, file_name, file_size, file_type, file_url, uploaded_by, uploaded_by_name)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       RETURNING *`,
      [
        attId,
        ticket.id,
        String(name).trim().slice(0, 255),
        size ? String(size).slice(0, 50) : 'File',
        type ? String(type).slice(0, 120) : 'application/octet-stream',
        safeUrl,
        req.user.id,
        req.user.name || 'User'
      ]
    );

    await db.query('UPDATE queries SET updated_at = NOW() WHERE id = $1', [ticket.id]);

    await logActivity(
      ticket.id,
      ticket.ticket_number,
      req.user,
      'Attachment Uploaded',
      `${req.user.name || 'User'} uploaded ${String(name).trim()}.`,
      'comment'
    );

    res.status(201).json({ success: true, data: result.rows[0] });
  } catch (err) {
    next(err);
  }
};

// @desc    Report inappropriate activity or misuse on ticket
// @route   POST /api/v1/queries/:id/report
exports.reportIssue = async (req, res, next) => {
  try {
    const existingRes = await db.query('SELECT * FROM queries WHERE id = $1', [req.params.id]);
    if (existingRes.rows.length === 0) {
      return res.status(404).json({ success: false, error: 'Ticket not found' });
    }
    const ticket = existingRes.rows[0];

    if (!canAccessTicket(ticket, req.user)) {
      return res.status(403).json({ success: false, error: 'Not authorized to report on this ticket' });
    }

    const { reason, details } = req.body;
    if (!reason || !String(reason).trim()) {
      return res.status(400).json({ success: false, error: 'Please select a reason for reporting.' });
    }

    const reportId = `rep-${Date.now()}`;
    const result = await db.query(
      `INSERT INTO ticket_reports (id, query_id, reported_by, reason, details)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING *`,
      [reportId, ticket.id, req.user.id, String(reason).trim().slice(0, 120), details ? String(details).trim() : '']
    );

    await logActivity(
      ticket.id,
      ticket.ticket_number,
      req.user,
      'Issue Reported',
      `Compliance report submitted (${String(reason).trim()}).`,
      'escalation'
    );

    res.status(201).json({ success: true, data: result.rows[0] });
  } catch (err) {
    next(err);
  }
};

// @desc    Accept / Claim Ticket using POSTGRESQL TRANSACTION LOCK
// @route   POST /api/v1/queries/:id/accept
// @access  EXPERT / ENGINEER / ADMIN
exports.acceptJobWithLock = async (req, res, next) => {
  const client = await db.pool.connect();

  try {
    await client.query('BEGIN');

    // 1. Lock row with SELECT ... FOR UPDATE
    const selectQuery = 'SELECT id, ticket_number, status, assigned_expert_id FROM queries WHERE id = $1 FOR UPDATE';
    const checkResult = await client.query(selectQuery, [req.params.id]);

    if (checkResult.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ success: false, error: 'Ticket not found.' });
    }

    const ticket = checkResult.rows[0];

    // 2. Concurrency check: If already claimed or not OPEN
    if (ticket.status !== 'OPEN') {
      await client.query('ROLLBACK');
      return res.status(409).json({
        success: false,
        error: `Lock Collision: Ticket ${ticket.ticket_number} is already claimed by another specialist (Status: ${ticket.status}).`
      });
    }

    // 3. Atomically update status and assign expert/engineer
    const isFieldEngineer = req.user.role === 'ENGINEER';
    const updateQuery = isFieldEngineer
      ? `UPDATE queries SET status = 'IN_PROGRESS', assigned_engineer_id = $1, updated_at = NOW() WHERE id = $2 RETURNING *`
      : `UPDATE queries SET status = 'IN_PROGRESS', assigned_expert_id = $1, updated_at = NOW() WHERE id = $2 RETURNING *`;

    const updateResult = await client.query(updateQuery, [req.user.id, req.params.id]);

    // 4. Record audit log
    await client.query(
      `INSERT INTO activity_logs (id, query_id, ticket_number, user_id, user_name, user_role, action, details, activity_type)
       VALUES ($1, $2, $3, $4, $5, $6, 'Ticket Assigned', $7, 'assignment')`,
      [
        `act-${Date.now()}`,
        ticket.id,
        ticket.ticket_number,
        req.user.id,
        req.user.name,
        req.user.role,
        `Assigned to ${req.user.name}. Status changed: Open → In Progress.`
      ]
    );

    await client.query(
      `INSERT INTO chat_messages (id, query_id, sender_id, message, is_system, is_internal_note, is_read, created_at)
       VALUES ($1, $2, $3, $4, true, false, true, NOW())`,
      [
        `msg-sys-${Date.now()}`,
        ticket.id,
        req.user.id,
        `Ticket assigned to ${req.user.name}. Status changed to In Progress.`
      ]
    );

    await client.query('COMMIT');

    res.status(200).json({
      success: true,
      message: `Successfully secured atomic lock on ${ticket.ticket_number}`,
      data: updateResult.rows[0]
    });
  } catch (err) {
    await client.query('ROLLBACK');
    next(err);
  } finally {
    client.release();
  }
};

// @desc    Update ticket status progression
// @route   PATCH /api/v1/queries/:id/status
exports.updateStatus = async (req, res, next) => {
  try {
    const { status, notes, engineerId } = req.body;
    if (!status || !VALID_STATUSES.includes(status)) {
      return res.status(400).json({ success: false, error: 'Invalid ticket status value.' });
    }

    const existingRes = await db.query('SELECT * FROM queries WHERE id = $1', [req.params.id]);
    if (existingRes.rows.length === 0) {
      return res.status(404).json({ success: false, error: 'Ticket not found' });
    }
    const ticket = existingRes.rows[0];

    if (req.user.role === 'CLIENT' && ticket.client_id !== req.user.id) {
      return res.status(403).json({ success: false, error: 'Not authorized to update this ticket' });
    }

    const result = engineerId
      ? await db.query(
          'UPDATE queries SET status = $1, assigned_engineer_id = $2, updated_at = NOW() WHERE id = $3 RETURNING *',
          [status, engineerId, req.params.id]
        )
      : status === 'CANCELLED'
      ? await db.query(
          'UPDATE queries SET status = $1, closed_at = NOW(), updated_at = NOW() WHERE id = $2 RETURNING *',
          [status, req.params.id]
        )
      : await db.query(
          'UPDATE queries SET status = $1, updated_at = NOW() WHERE id = $2 RETURNING *',
          [status, req.params.id]
        );

    const prevLabel = STATUS_LABELS[ticket.status] || ticket.status;
    const nextLabel = STATUS_LABELS[status] || status;
    const cleanNote = notes && String(notes).trim() ? String(notes).trim() : '';
    const detailText = cleanNote
      ? `${prevLabel} → ${nextLabel}. Remark: ${cleanNote}`
      : `${prevLabel} → ${nextLabel}`;

    await logActivity(
      ticket.id,
      ticket.ticket_number,
      req.user,
      engineerId ? 'Ticket Assigned' : 'Status Changed',
      detailText,
      engineerId ? 'assignment' : 'status_change'
    );
    await postSystemMessage(
      ticket.id,
      req.user,
      cleanNote
        ? `Status updated to ${nextLabel} by ${req.user.name || 'Specialist'}: ${cleanNote}`
        : `Status updated from ${prevLabel} to ${nextLabel} by ${req.user.name || 'Specialist'}.`
    );

    res.status(200).json({ success: true, data: result.rows[0] });
  } catch (err) {
    next(err);
  }
};

// @desc    Add work log to ticket
// @route   POST /api/v1/queries/:id/work-logs
exports.addWorkLog = async (req, res, next) => {
  try {
    const existingRes = await db.query('SELECT * FROM queries WHERE id = $1', [req.params.id]);
    if (existingRes.rows.length === 0) {
      return res.status(404).json({ success: false, error: 'Ticket not found' });
    }
    const ticket = existingRes.rows[0];

    if (!canAccessTicket(ticket, req.user)) {
      return res.status(403).json({ success: false, error: 'Not authorized to log work on this ticket' });
    }

    const { hoursSpent, notes, isDiagnostic } = req.body;
    const logId = `wl-${Date.now()}`;
    const result = await db.query(
      `INSERT INTO work_logs (id, query_id, author_id, hours_spent, notes, is_diagnostic, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, NOW())
       RETURNING *`,
      [
        logId,
        req.params.id,
        req.user.id,
        hoursSpent !== undefined ? parseFloat(hoursSpent) : 0.5,
        notes || '',
        Boolean(isDiagnostic)
      ]
    );

    await logActivity(
      ticket.id,
      ticket.ticket_number,
      req.user,
      req.user.role === 'CLIENT' ? 'Client Added Comment' : 'Engineer Logged Work',
      notes || 'Work log entry recorded',
      'comment'
    );

    res.status(201).json({ success: true, data: result.rows[0] });
  } catch (err) {
    next(err);
  }
};

// @desc    Resolve query with summary
// @route   POST /api/v1/queries/:id/resolve
exports.resolveQuery = async (req, res, next) => {
  try {
    const { resolutionSummary, preventiveMeasures } = req.body;
    const cleanSummary = resolutionSummary ? String(resolutionSummary).trim() : '';
    if (!cleanSummary) {
      return res.status(400).json({
        success: false,
        error: 'Please enter a resolution remark before marking the ticket as Resolved.'
      });
    }

    const result = await db.query(
      `UPDATE queries 
       SET status = 'RESOLVED',
           resolution_summary = $1,
           preventive_measures = $2,
           resolved_by = $3,
           resolved_at = NOW(),
           updated_at = NOW() 
       WHERE id = $4 
       RETURNING *`,
      [cleanSummary, preventiveMeasures ? String(preventiveMeasures).trim() : '', req.user.id, req.params.id]
    );
    if (result.rows.length === 0) return res.status(404).json({ success: false, error: 'Ticket not found' });

    const ticket = result.rows[0];
    await logActivity(
      ticket.id,
      ticket.ticket_number,
      req.user,
      'Ticket Resolved',
      `Resolved by ${req.user.name || 'Specialist'}: ${cleanSummary}`,
      'resolution'
    );
    await postSystemMessage(
      ticket.id,
      req.user,
      `Ticket marked as Resolved by ${req.user.name || 'Specialist'}. Resolution Remark: ${cleanSummary}`
    );

    res.status(200).json({ success: true, data: ticket });
  } catch (err) {
    next(err);
  }
};

// @desc    Client confirms resolution & ratings
// @route   POST /api/v1/queries/:id/confirm
exports.confirmQuery = async (req, res, next) => {
  try {
    const existingRes = await db.query('SELECT * FROM queries WHERE id = $1', [req.params.id]);
    if (existingRes.rows.length === 0) {
      return res.status(404).json({ success: false, error: 'Ticket not found' });
    }
    const existing = existingRes.rows[0];

    if (req.user.role === 'CLIENT' && existing.client_id !== req.user.id) {
      return res.status(403).json({ success: false, error: 'Not authorized to confirm this ticket' });
    }

    const { clientRating, clientFeedback } = req.body;
    const parsedRating = Math.min(5, Math.max(1, parseInt(clientRating || '5', 10) || 5));

    const result = await db.query(
      `UPDATE queries 
       SET status = 'CLIENT_CONFIRMED',
           client_rating = $1,
           client_feedback = $2,
           closed_at = NOW(),
           is_payment_released = true,
           updated_at = NOW() 
       WHERE id = $3 
       RETURNING *`,
      [parsedRating, clientFeedback || '', req.params.id]
    );

    const ticket = result.rows[0];
    await logActivity(
      ticket.id,
      ticket.ticket_number,
      req.user,
      'Resolution Confirmed',
      `Client confirmed resolution with ${parsedRating}/5 rating.`,
      'resolution'
    );
    await postSystemMessage(
      ticket.id,
      req.user,
      `Resolution confirmed by ${req.user.name || 'Client'} (${parsedRating}/5 stars).`
    );

    res.status(200).json({ success: true, data: ticket });
  } catch (err) {
    next(err);
  }
};
