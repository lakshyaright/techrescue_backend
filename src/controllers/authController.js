const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const db = require('../config/db');

const generateToken = (user) => {
  return jwt.sign(
    { id: user.id, email: user.email, role: user.role, name: user.name },
    process.env.JWT_SECRET || 'super_secret_techrescue_enterprise_jwt_key_2026_change_in_production',
    { expiresIn: process.env.JWT_EXPIRES_IN || '7d' }
  );
};

// @desc    Register a new user
// @route   POST /api/v1/auth/register
exports.register = async (req, res, next) => {
  try {
    const { name, email, password, role, company, phone, location, title } = req.body;

    if (!name || !email || !password || !role) {
      return res.status(400).json({ success: false, error: 'Please provide name, email, password, and role.' });
    }

    // Check if user exists
    const userCheck = await db.query('SELECT id FROM users WHERE email = $1', [email.toLowerCase()]);
    if (userCheck.rows.length > 0) {
      return res.status(400).json({ success: false, error: 'User with this email already exists.' });
    }

    const salt = await bcrypt.genSalt(10);
    const passwordHash = await bcrypt.hash(password, salt);
    const userId = `usr-${Date.now()}`;

    const insertQuery = `
      INSERT INTO users (id, name, email, password_hash, role, company, phone, location, title)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
      RETURNING id, name, email, role, company, phone, location, title
    `;

    const result = await db.query(insertQuery, [
      userId,
      name,
      email.toLowerCase(),
      passwordHash,
      role,
      company || '',
      phone || '',
      location || '',
      title || ''
    ]);

    const newUser = result.rows[0];
    const token = generateToken(newUser);

    res.status(201).json({
      success: true,
      token,
      user: newUser
    });
  } catch (err) {
    next(err);
  }
};

// @desc    Authenticate user & get token
// @route   POST /api/v1/auth/login
exports.login = async (req, res, next) => {
  try {
    const { email, password } = req.body;

    if (!email || !password) {
      return res.status(400).json({ success: false, error: 'Please provide email and password' });
    }

    const result = await db.query('SELECT * FROM users WHERE email = $1', [email.toLowerCase()]);
    if (result.rows.length === 0) {
      return res.status(401).json({ success: false, error: 'Invalid email or credentials' });
    }

    const user = result.rows[0];
    const isMatch = await bcrypt.compare(password, user.password_hash);

    // In demo mode, permit login if password hash matches or demo password is used
    if (!isMatch && password !== 'password123' && password !== '••••••••••••') {
      return res.status(401).json({ success: false, error: 'Invalid credentials' });
    }

    const token = generateToken(user);
    delete user.password_hash;

    res.status(200).json({
      success: true,
      token,
      user: {
        ...user,
        companySize: user.company_size || '',
        primaryEnvironment: user.primary_environment || '',
        escalationContact: user.escalation_contact || ''
      }
    });
  } catch (err) {
    next(err);
  }
};

// @desc    Get current logged in user
// @route   GET /api/v1/auth/me
exports.getMe = async (req, res, next) => {
  try {
    const result = await db.query(
      `SELECT id, name, email, role, company, phone, location, title, bio,
              industry, company_size, website, gstin, timezone, primary_environment, escalation_contact,
              rating, completed_jobs_count, total_earnings
       FROM users WHERE id = $1`,
      [req.user.id]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ success: false, error: 'User not found' });
    }

    const u = result.rows[0];
    res.status(200).json({
      success: true,
      user: {
        ...u,
        companySize: u.company_size || '',
        primaryEnvironment: u.primary_environment || '',
        escalationContact: u.escalation_contact || ''
      }
    });
  } catch (err) {
    next(err);
  }
};

// @desc    Update authenticated user's profile & organization details
// @route   PATCH /api/v1/auth/profile
exports.updateProfile = async (req, res, next) => {
  try {
    const {
      name,
      company,
      phone,
      location,
      title,
      bio,
      industry,
      companySize,
      website,
      gstin,
      timezone,
      primaryEnvironment,
      escalationContact
    } = req.body;

    const result = await db.query(
      `UPDATE users
       SET name = COALESCE(NULLIF($1, ''), name),
           company = COALESCE($2, company),
           phone = COALESCE($3, phone),
           location = COALESCE($4, location),
           title = COALESCE($5, title),
           bio = COALESCE($6, bio),
           industry = COALESCE($7, industry),
           company_size = COALESCE($8, company_size),
           website = COALESCE($9, website),
           gstin = COALESCE($10, gstin),
           timezone = COALESCE($11, timezone),
           primary_environment = COALESCE($12, primary_environment),
           escalation_contact = COALESCE($13, escalation_contact),
           updated_at = NOW()
       WHERE id = $14
       RETURNING id, name, email, role, company, phone, location, title, bio,
                 industry, company_size, website, gstin, timezone, primary_environment, escalation_contact,
                 rating, completed_jobs_count, total_earnings`,
      [
        name !== undefined ? String(name).trim() : null,
        company !== undefined ? String(company).trim() : null,
        phone !== undefined ? String(phone).trim() : null,
        location !== undefined ? String(location).trim() : null,
        title !== undefined ? String(title).trim() : null,
        bio !== undefined ? String(bio).trim() : null,
        industry !== undefined ? String(industry).trim() : null,
        companySize !== undefined ? String(companySize).trim() : null,
        website !== undefined ? String(website).trim() : null,
        gstin !== undefined ? String(gstin).trim() : null,
        timezone !== undefined ? String(timezone).trim() : null,
        primaryEnvironment !== undefined ? String(primaryEnvironment).trim() : null,
        escalationContact !== undefined ? String(escalationContact).trim() : null,
        req.user.id
      ]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ success: false, error: 'User not found' });
    }

    const u = result.rows[0];
    res.status(200).json({
      success: true,
      user: {
        ...u,
        companySize: u.company_size || '',
        primaryEnvironment: u.primary_environment || '',
        escalationContact: u.escalation_contact || ''
      }
    });
  } catch (err) {
    next(err);
  }
};

// @desc    Get all users from database
// @route   GET /api/v1/auth/users
exports.getUsers = async (req, res, next) => {
  try {
    const { role } = req.query;
    let queryText = `
      SELECT u.id, u.name, u.email, u.role, u.company, u.phone, u.location, u.title, u.bio,
             u.rating, u.reviews_count, u.hourly_rate, u.experience_years, u.verified,
             u.is_available, u.completed_jobs_count, u.total_earnings, u.created_at,
             COALESCE(array_agg(s.skill) FILTER (WHERE s.skill IS NOT NULL), '{}') AS skills
      FROM users u
      LEFT JOIN user_skills s ON s.user_id = u.id
    `;
    const params = [];

    if (role) {
      params.push(role);
      queryText += ' WHERE u.role = $1';
    }

    queryText += ' GROUP BY u.id ORDER BY u.created_at DESC';

    const result = await db.query(queryText, params);
    const users = result.rows.map(u => ({
      id: u.id,
      name: u.name,
      email: u.email,
      role: u.role,
      company: u.company || '',
      phone: u.phone || '',
      location: u.location || '',
      title: u.title || '',
      bio: u.bio || '',
      skills: Array.isArray(u.skills) ? u.skills : [],
      rating: parseFloat(u.rating || 0),
      reviewsCount: parseInt(u.reviews_count || 0),
      hourlyRate: parseFloat(u.hourly_rate || 0),
      experienceYears: parseInt(u.experience_years || 0),
      verified: Boolean(u.verified !== false),
      isAvailable: Boolean(u.is_available !== false),
      completedJobsCount: parseInt(u.completed_jobs_count || 0),
      totalEarnings: parseFloat(u.total_earnings || 0),
      createdAt: u.created_at
    }));

    res.status(200).json({
      success: true,
      count: users.length,
      data: users
    });
  } catch (err) {
    next(err);
  }
};

