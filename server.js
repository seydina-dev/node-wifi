// server.js - Main billing server (sql.js version)
const express = require('express');
const bodyParser = require('body-parser');
const path = require('path');
const { initDatabase, runQuery, getOne, getAll, saveDatabase, generateId, generateCode, addDays } = require('./database');

const app = express();
const PORT = 3000;
const SERVER_IP = '192.168.177.210';

// Middleware
app.use(bodyParser.json());
app.use(bodyParser.urlencoded({ extended: true }));
app.use(express.static('public'));

// ============================================
// ADMIN API ENDPOINTS
// ============================================

// Generate voucher
app.post('/api/admin/generate-voucher', (req, res) => {
  try {
    const { duration, customerPhone } = req.body;
    const durationDays = parseInt(duration) || 1;
    const price = durationDays * 100; // 100 FCFA per day

    const voucher = {
      id: generateId(),
      username: generateCode(6),
      password: generateCode(8),
      duration_days: durationDays,
      price: price,
      created_at: new Date().toISOString(),
      expires_at: addDays(new Date(), durationDays).toISOString(),
      is_used: 0,
      customer_phone: customerPhone || null
    };

    runQuery(
      `INSERT INTO vouchers (id, username, password, duration_days, price, created_at, expires_at, is_used, customer_phone)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [voucher.id, voucher.username, voucher.password, voucher.duration_days, 
       voucher.price, voucher.created_at, voucher.expires_at, voucher.is_used, 
       voucher.customer_phone]
    );

    // Record payment
    const payment = {
      id: generateId(),
      voucher_id: voucher.id,
      amount: price,
      method: 'cash',
      recorded_at: new Date().toISOString()
    };

    runQuery(
      `INSERT INTO payments (id, voucher_id, amount, method, recorded_at)
       VALUES (?, ?, ?, ?, ?)`,
      [payment.id, payment.voucher_id, payment.amount, payment.method, payment.recorded_at]
    );

    console.log(`✅ Voucher created: ${voucher.username} / ${voucher.password}`);
    res.json({ success: true, voucher });
  } catch (error) {
    console.error('Error creating voucher:', error);
    res.status(500).json({ error: 'Failed to create voucher' });
  }
});

// Get all vouchers
app.get('/api/admin/vouchers', (req, res) => {
  try {
    const vouchers = getAll(`SELECT * FROM vouchers ORDER BY created_at DESC LIMIT 50`);
    res.json({ vouchers });
  } catch (error) {
    res.status(500).json({ error: 'Database error' });
  }
});

// Get dashboard stats
app.get('/api/admin/stats', (req, res) => {
  try {
    const stats = {};

    // Total revenue
    const revenueRow = getOne(`SELECT SUM(amount) as total FROM payments`);
    stats.totalRevenue = revenueRow?.total || 0;

    // Active sessions
    const sessionsRow = getOne(`SELECT COUNT(*) as count FROM sessions WHERE is_active = 1`);
    stats.activeSessions = sessionsRow?.count || 0;

    // Total vouchers
    const vouchersRow = getOne(`SELECT COUNT(*) as count FROM vouchers`);
    stats.totalVouchers = vouchersRow?.count || 0;

    // Vouchers used
    const usedRow = getOne(`SELECT COUNT(*) as count FROM vouchers WHERE is_used = 1`);
    stats.vouchersUsed = usedRow?.count || 0;

    res.json(stats);
  } catch (error) {
    res.status(500).json({ error: 'Database error' });
  }
});

// ============================================
// CUSTOMER API ENDPOINTS
// ============================================

// Customer login
app.post('/api/customer/login', (req, res) => {
  try {
    const { username, password, deviceId } = req.body;

    if (!username || !password) {
      return res.status(400).json({ 
        success: false, 
        error: 'Nom d\'utilisateur et mot de passe requis' 
      });
    }

    // Find voucher
    const voucher = getOne(
      `SELECT * FROM vouchers WHERE username = ? AND password = ?`,
      [username, password]
    );

    if (!voucher) {
      return res.status(401).json({ 
        success: false, 
        error: 'Code invalide' 
      });
    }

    // Check if expired
    if (new Date(voucher.expires_at) < new Date()) {
      return res.status(401).json({ 
        success: false, 
        error: 'Code expiré' 
      });
    }

    // Check if already used by different device
    if (voucher.is_used === 1) {
      const existingSession = getOne(
        `SELECT * FROM sessions WHERE voucher_id = ? AND is_active = 1`,
        [voucher.id]
      );
      
      if (existingSession && existingSession.device_id !== deviceId) {
        return res.status(401).json({ 
          success: false, 
          error: 'Code déjà utilisé sur un autre appareil' 
        });
      }
    }

    // Create session
    const session = {
      id: generateId(),
      voucher_id: voucher.id,
      device_id: deviceId,
      started_at: new Date().toISOString(),
      expires_at: voucher.expires_at,
      is_active: 1
    };

    runQuery(
      `INSERT INTO sessions (id, voucher_id, device_id, started_at, expires_at, is_active)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [session.id, session.voucher_id, session.device_id, 
       session.started_at, session.expires_at, session.is_active]
    );

    // Mark voucher as used
    runQuery(
      `UPDATE vouchers SET is_used = 1, used_at = ? WHERE id = ?`,
      [new Date().toISOString(), voucher.id]
    );

    console.log(`✅ Customer logged in: ${username}`);
    res.json({
      success: true,
      session: {
        id: session.id,
        expiresAt: session.expires_at,
        durationDays: voucher.duration_days
      }
    });
  } catch (error) {
    console.error('Login error:', error);
    res.status(500).json({ success: false, error: 'Erreur de connexion' });
  }
});

// Check session status
app.post('/api/customer/check-session', (req, res) => {
  try {
    const { sessionId } = req.body;

    const session = getOne(
      `SELECT * FROM sessions WHERE id = ? AND is_active = 1`,
      [sessionId]
    );

    if (!session) {
      return res.json({ valid: false });
    }

    // Check if expired
    if (new Date(session.expires_at) < new Date()) {
      runQuery(`UPDATE sessions SET is_active = 0 WHERE id = ?`, [session.id]);
      return res.json({ valid: false, expired: true });
    }

    res.json({ 
      valid: true, 
      expiresAt: session.expires_at 
    });
  } catch (error) {
    res.json({ valid: false });
  }
});

// Logout
app.post('/api/customer/logout', (req, res) => {
  try {
    const { sessionId } = req.body;
    runQuery(`UPDATE sessions SET is_active = 0 WHERE id = ?`, [sessionId]);
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ success: false });
  }
});

// ============================================
// CLEANUP - Remove expired sessions every 5 minutes
// ============================================
setInterval(() => {
  try {
    const now = new Date().toISOString();
    runQuery(
      `UPDATE sessions SET is_active = 0 WHERE is_active = 1 AND expires_at < ?`,
      [now]
    );
    console.log('🧹 Cleaned up expired sessions');
  } catch (error) {
    console.error('Cleanup error:', error);
  }
}, 5 * 60 * 1000); // Every 5 minutes

// ============================================
// START SERVER
// ============================================
async function startServer() {
  try {
    // Initialize database first
    await initDatabase();
    
    app.listen(PORT, '0.0.0.0', () => {
      console.log('');
      console.log('═══════════════════════════════════════════════');
      console.log('🚀 WiFi Billing Server Started!');
      console.log('═══════════════════════════════════════════════');
      console.log(`📱 Server IP: ${SERVER_IP}`);
      console.log(`🌐 Customer Login: http://${SERVER_IP}:${PORT}/`);
      console.log(`🔧 Admin Panel: http://${SERVER_IP}:${PORT}/admin`);
      console.log('═══════════════════════════════════════════════');
      console.log('');
      console.log('💡 Next steps:');
      console.log('1. Connect test device to "YourWiFiMVP" hotspot');
      console.log('2. Open admin panel to generate voucher');
      console.log('3. Use voucher to login as customer');
      console.log('');
    });
  } catch (error) {
    console.error('❌ Failed to start server:', error);
    process.exit(1);
  }
}

startServer();