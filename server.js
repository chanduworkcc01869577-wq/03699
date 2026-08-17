import express from 'express';
import http from 'http';
import { Server } from 'socket.io';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: {
    origin: '*',
  },
});

app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true, limit: '10mb' }));

// ----------------------------------------------------
// Persistent In-Memory State & Real-Time Sync Registry
// ----------------------------------------------------
let systemSettings = {
  storeOpen: true,
  maintenanceMode: false,
  allowDemoLogin: true,
  autoApproval: false,
  captchaSize: 'small',
  customLogo: null,
  gstType: 'percent',
  gstValue: 5,
  platformFeeType: 'fixed',
  platformFeeValue: 10,
  supportEmail: 'support@vouchtrim.app',
  supportWhatsapp: '+91 90000 12345',
};

// Real user accounts store
let users = [
  {
    id: 1,
    uid: 'ADMIN',
    name: 'Platform Administrator',
    email: 'admin@gmail.com',
    role: 'admin',
    phone: '+91 90000 12345',
    whatsapp: '+91 90000 12345',
    gender: 'Other',
    dob: '1990-01-01',
    displayMode: 'dark',
    lang: 'en',
    profileCompleted: true,
    status: 'active',
    registeredIp: '127.0.0.1',
    lastIp: '127.0.0.1',
    deviceFp: 'fp_admin_master',
    joinedAt: new Date(Date.now() - 30 * 86400000).toISOString(),
    isImmutable: true,
  },
  {
    id: 2,
    uid: '202600001',
    name: 'Rahul Sharma',
    email: 'rahul.demo@gmail.com',
    role: 'customer',
    phone: '+91 98765 43210',
    whatsapp: '+91 98765 43210',
    gender: 'Male',
    dob: '1998-05-14',
    displayMode: 'dark',
    lang: 'en',
    profileCompleted: true,
    status: 'active',
    registeredIp: '127.0.0.1',
    lastIp: '127.0.0.1',
    deviceFp: 'fp_rahul_demo',
    joinedAt: new Date(Date.now() - 7 * 86400000).toISOString(),
    isImmutable: true,
  },
];

let suspendedUsers = new Map(); // email/uid -> { reason, suspendedAt, until }
let liveSessions = new Map(); // socket.id -> session data
let securityViolations = [];
let vpnAuditLogs = [];

// Helper to extract client IP accurately
function getClientIp(req) {
  const forwarded = req.headers['x-forwarded-for'];
  if (forwarded) {
    return forwarded.split(',')[0].trim();
  }
  return req.socket?.remoteAddress || req.ip || '127.0.0.1';
}

// ----------------------------------------------------
// Socket.IO Real-Time Management & Customer-Admin Live Link
// ----------------------------------------------------
io.on('connection', (socket) => {
  const clientIp = socket.handshake.headers['x-forwarded-for']
    ? socket.handshake.headers['x-forwarded-for'].split(',')[0].trim()
    : socket.handshake.address || '127.0.0.1';

  // Record initial session
  liveSessions.set(socket.id, {
    socketId: socket.id,
    ip: clientIp,
    user: null,
    currentPage: 'Home',
    connectedAt: new Date().toISOString(),
    lastActive: Date.now(),
    device: socket.handshake.headers['user-agent'] || 'Web Browser',
  });

  broadcastLiveSessions();

  // Client identifies itself
  socket.on('user:identify', (data) => {
    const session = liveSessions.get(socket.id);
    if (session && data) {
      session.user = {
        name: data.name || 'Guest User',
        email: data.email || 'guest@vouchtrim.app',
        role: data.role || 'customer',
        uid: data.userId || 'GUEST',
      };
      session.currentPage = data.currentPage || session.currentPage;
      session.deviceFp = data.deviceFp || 'DEV-FP';
      session.isVpn = false;
      liveSessions.set(socket.id, session);
      broadcastLiveSessions();

      // Check if this identified user is suspended
      const emailLower = (data.email || '').toLowerCase();
      if (suspendedUsers.has(emailLower) || suspendedUsers.has(data.userId)) {
        const susp = suspendedUsers.get(emailLower) || suspendedUsers.get(data.userId);
        socket.emit('user:banned', {
          email: data.email,
          userId: data.userId,
          reason: susp.reason || 'Account suspended by Administrator',
          ip: clientIp,
        });
      }
    }
  });

  // User navigates views
  socket.on('user:page_change', (page) => {
    const session = liveSessions.get(socket.id);
    if (session) {
      session.currentPage = page;
      session.lastActive = Date.now();
      broadcastLiveSessions();
    }
  });

  // Customer activity event (cart, wallet, orders) for real-time analysis
  socket.on('customer:activity', (activity) => {
    io.emit('admin:customer_activity', {
      ...activity,
      timestamp: new Date().toISOString(),
    });
  });

  // Admin config update broadcast
  socket.on('admin:update_config', (config) => {
    systemSettings = { ...systemSettings, ...config };
    io.emit('system:config_changed', systemSettings);
  });

  // Admin suspends user
  socket.on('admin:suspend_user', (data) => {
    if (data && data.email) {
      const emailLower = data.email.toLowerCase();
      suspendedUsers.set(emailLower, {
        reason: data.reason || 'Account access suspended by Administrator.',
        until: data.until || 'permanent',
        suspendedAt: new Date().toISOString(),
      });
      if (data.userId) {
        suspendedUsers.set(data.userId, suspendedUsers.get(emailLower));
      }
      // Broadcast ban notice to the suspended user
      io.emit('user:banned', {
        email: data.email,
        userId: data.userId,
        reason: data.reason || 'Account access suspended by Administrator.',
        ip: clientIp,
      });
      broadcastLiveSessions();
    }
  });

  // Admin reactivates user
  socket.on('admin:reactivate_user', (data) => {
    if (data && data.email) {
      const emailLower = data.email.toLowerCase();
      suspendedUsers.delete(emailLower);
      if (data.userId) suspendedUsers.delete(data.userId);
      io.emit('user:reactivated', {
        email: data.email,
        userId: data.userId,
      });
      broadcastLiveSessions();
    }
  });

  socket.on('disconnect', () => {
    liveSessions.delete(socket.id);
    broadcastLiveSessions();
  });
});

function broadcastLiveSessions() {
  const sessionList = Array.from(liveSessions.values()).map((s) => ({
    socketId: s.socketId,
    ip: s.ip,
    name: s.user?.name || 'Active User',
    email: s.user?.email || '',
    role: s.user?.role || 'customer',
    userId: s.user?.uid || '',
    user: s.user,
    currentPage: s.currentPage,
    connectedAt: s.connectedAt,
    deviceFp: s.deviceFp,
    device: s.device,
    isVpn: false,
    isSuspended: s.user?.email ? suspendedUsers.has(s.user.email.toLowerCase()) : false,
  }));
  io.emit('admin:live_sessions', { sessions: sessionList, count: sessionList.length });
}

// ----------------------------------------------------
// API Endpoints: System & Configuration
// ----------------------------------------------------

// Health check endpoint
app.get('/api/health', (req, res) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

// GET system settings
app.get('/api/system/settings', (req, res) => {
  res.json({
    settings: systemSettings,
    clientIp: getClientIp(req),
    timestamp: new Date().toISOString(),
  });
});

// POST toggle demo login (Admin action)
app.post('/api/admin/toggle-demo-login', (req, res) => {
  const { enabled } = req.body;
  systemSettings.allowDemoLogin = Boolean(enabled);
  io.emit('system:config_changed', systemSettings);
  res.json({ success: true, allowDemoLogin: systemSettings.allowDemoLogin });
});

// POST update system settings (Admin only - broadcast to all devices)
app.post('/api/system/settings', (req, res) => {
  const newSettings = req.body;
  systemSettings = { ...systemSettings, ...newSettings };
  io.emit('system:config_changed', systemSettings);
  res.json({ success: true, settings: systemSettings });
});

// GET client IP & network diagnostics
app.get('/api/security/client-ip', (req, res) => {
  const ip = getClientIp(req);
  res.json({
    ip,
    isVpn: false,
    timestamp: new Date().toISOString(),
  });
});

// POST simulated VPN violation
app.post('/api/security/vpn-test-simulation', (req, res) => {
  const { email, name, uid, deviceFp, reason, ip } = req.body;
  const clientIp = ip || getClientIp(req);

  const attemptLog = {
    id: 'VPN-' + Date.now(),
    timestamp: new Date().toISOString(),
    ip: clientIp,
    email: email || 'test@vpn.com',
    name: name || 'Test User',
    uid: uid || 'GUEST',
    deviceFp: deviceFp || 'DEV-TEST',
    reason: reason || 'Simulated Test VPN / Proxy Violation',
    actionTaken: 'FLAGGED_TEST',
  };

  vpnAuditLogs.unshift(attemptLog);
  io.emit('security:vpn_alert', attemptLog);
  res.json({ success: true, logged: attemptLog });
});

// ----------------------------------------------------
// API Endpoints: User Management & Mandatory Onboarding
// ----------------------------------------------------

// POST User Onboarding / Profile completion
app.post('/api/users/profile', (req, res) => {
  const { name, email, phone, whatsapp, gender, dob, displayMode, lang, deviceFp, role = 'customer' } = req.body;
  const ip = getClientIp(req);

  if (!email || !name) {
    return res.status(400).json({ error: 'Name and Email are required.' });
  }

  let user = users.find((u) => u.email.toLowerCase() === email.toLowerCase());

  if (user) {
    user.name = name;
    user.phone = phone || user.phone;
    user.whatsapp = whatsapp || user.whatsapp;
    user.gender = gender || user.gender;
    user.dob = dob || user.dob;
    user.displayMode = displayMode || 'dark';
    user.lang = lang || 'en';
    user.profileCompleted = true;
    user.isImmutable = true;
    user.lastIp = ip;
  } else {
    // Register new user
    const nextUid = '2026' + String(users.length + 1).padStart(5, '0');
    user = {
      id: users.length + 1,
      uid: nextUid,
      name,
      email,
      role,
      phone: phone || '+91 98765 43210',
      whatsapp: whatsapp || '+91 98765 43210',
      gender: gender || 'Male',
      dob: dob || '1998-05-14',
      displayMode: displayMode || 'dark',
      lang: lang || 'en',
      profileCompleted: true,
      status: 'active',
      registeredIp: ip,
      lastIp: ip,
      deviceFp: deviceFp || 'fp_' + Date.now(),
      joinedAt: new Date().toISOString(),
      isImmutable: true,
    };
    users.push(user);
  }

  io.emit('admin:user_registered', user);
  res.json({ success: true, user });
});

// GET all users (Admin only)
app.get('/api/admin/users', (req, res) => {
  res.json({
    users,
    total: users.length,
    activeCount: users.filter((u) => u.status === 'active').length,
    bannedCount: users.filter((u) => u.status === 'permanently_banned').length,
  });
});

// GET security audit & VPN logs (Admin)
app.get('/api/admin/security-logs', (req, res) => {
  res.json({
    vpnLogs: vpnAuditLogs,
    violations: securityViolations,
    liveSessionsCount: liveSessions.size,
  });
});

// Serve static files
app.use(express.static(__dirname));

// Fallback to index.html for SPA routes
app.get('*', (req, res) => {
  res.sendFile(path.join(__dirname, 'index.html'));
});

const PORT = parseInt(process.env.PORT, 10) || 3000;
const HOST = process.env.HOST || '0.0.0.0';

server.listen(PORT, HOST, () => {
  console.log(`Server running at http://${HOST}:${PORT}`);
});
