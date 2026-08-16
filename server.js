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

app.use(express.json());

// In-memory data storage
const users = [
  { id: 1, uid: '202600001', name: 'Alex Johnson', email: 'alex@example.com', role: 'admin' },
  { id: 2, uid: '202600002', name: 'Priya Sharma', email: 'priya@example.com', role: 'customer' },
];

const orders = [
  { id: 'ORD-101', user_id: 2, product_id: 'amazon', status: 'delivered', delivered_at: new Date().toISOString() },
  { id: 'ORD-102', user_id: 2, product_id: 'apple', status: 'processing', delivered_at: null },
];

let reviews = [
  {
    id: 1,
    order_id: 'ORD-101',
    product_id: 'amazon',
    user_id: 2,
    rating: 5,
    review_text: 'Instant delivery code worked flawlessly. Super seamless checkout!',
    reviewer_name: 'Priya S.',
    is_edited_by_admin: false,
    admin_reply: 'Thanks Priya! Glad you had a great experience.',
    admin_reply_at: new Date().toISOString(),
    status: 'visible',
    created_at: new Date(Date.now() - 3600000).toISOString(),
    updated_at: new Date(Date.now() - 3600000).toISOString(),
  },
  {
    id: 2,
    order_id: 'ORD-100',
    product_id: 'apple',
    user_id: 1,
    rating: 5,
    review_text: 'Received Apple gift card code in under 60 seconds.',
    reviewer_name: 'Alex J.',
    is_edited_by_admin: false,
    admin_reply: null,
    admin_reply_at: null,
    status: 'visible',
    created_at: new Date(Date.now() - 7200000).toISOString(),
    updated_at: new Date(Date.now() - 7200000).toISOString(),
  },
];

let moderationLogs = [];

// Socket.io room handlers
io.on('connection', (socket) => {
  socket.on('join', (room) => {
    socket.join(room);
  });
});

// API Routes
// PATCH /api/admin/orders/:orderId/status
app.patch('/api/admin/orders/:orderId/status', (req, res) => {
  const { orderId } = req.params;
  const { status } = req.body;
  const allowed = ['pending', 'processing', 'delivered', 'cancelled'];
  if (!allowed.includes(status)) {
    return res.status(400).json({ error: `status must be one of: ${allowed.join(', ')}` });
  }

  let order = orders.find((o) => String(o.id) === String(orderId));
  if (!order) {
    order = { id: orderId, user_id: 2, product_id: 'amazon', status: 'pending', delivered_at: null };
    orders.push(order);
  }

  order.status = status;
  if (status === 'delivered') {
    order.delivered_at = new Date().toISOString();
  }

  io.to(`order:${orderId}`).emit('order:status_changed', order);
  res.json(order);
});

// GET /api/orders/:orderId/review-status
app.get('/api/orders/:orderId/review-status', (req, res) => {
  const { orderId } = req.params;
  const order = orders.find((o) => String(o.id) === String(orderId)) || {
    id: orderId,
    status: 'delivered',
    delivered_at: new Date().toISOString(),
  };

  const existingReview = reviews.find((r) => String(r.order_id) === String(orderId));

  res.json({
    locked: order.status !== 'delivered',
    reason: order.status !== 'delivered' ? 'Reviews unlock once your order is marked delivered.' : null,
    alreadyReviewed: Boolean(existingReview),
    deliveredAt: order.delivered_at,
  });
});

// POST /api/reviews
app.post('/api/reviews', (req, res) => {
  const { orderId, rating, reviewText, productId } = req.body;

  if (typeof reviewText !== 'string' || reviewText.trim().length < 10) {
    return res.status(400).json({ error: 'Review is too short. Please write at least 10 characters.' });
  }
  if (reviewText.trim().length > 320) {
    return res.status(400).json({ error: 'Keep it to about 2–3 lines (max 320 characters).' });
  }
  if (!Number.isInteger(rating) || rating < 1 || rating > 5) {
    return res.status(400).json({ error: 'Rating must be an integer from 1 to 5.' });
  }

  const existingReview = reviews.find((r) => String(r.order_id) === String(orderId));
  if (existingReview) {
    return res.status(409).json({ error: 'You already reviewed this order.' });
  }

  const newReview = {
    id: reviews.length ? Math.max(...reviews.map((r) => r.id)) + 1 : 1,
    order_id: orderId,
    product_id: productId || 'amazon',
    user_id: 2,
    rating,
    review_text: reviewText.trim(),
    reviewer_name: 'Customer',
    is_edited_by_admin: false,
    admin_reply: null,
    admin_reply_at: null,
    status: 'visible',
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  };

  reviews.unshift(newReview);
  io.to(`product:${newReview.product_id}`).emit('review:created', newReview);

  res.status(201).json(newReview);
});

// GET /api/products/:productId/reviews
app.get('/api/products/:productId/reviews', (req, res) => {
  const { productId } = req.params;
  const filtered = reviews
    .filter((r) => (productId === 'all' || String(r.product_id) === String(productId)) && r.status === 'visible')
    .sort((a, b) => new Date(b.created_at) - new Date(a.created_at));

  res.json(filtered);
});

// POST /api/admin/reviews/:reviewId/reply
app.post('/api/admin/reviews/:reviewId/reply', (req, res) => {
  const { reviewId } = req.params;
  const { replyText } = req.body;

  if (!replyText || replyText.trim().length === 0) {
    return res.status(400).json({ error: 'Reply text cannot be empty.' });
  }

  const review = reviews.find((r) => String(r.id) === String(reviewId));
  if (!review) return res.status(404).json({ error: 'Review not found' });

  review.admin_reply = replyText.trim();
  review.admin_reply_at = new Date().toISOString();
  review.updated_at = new Date().toISOString();

  moderationLogs.push({
    id: moderationLogs.length + 1,
    review_id: review.id,
    order_id: review.order_id,
    action: 'reply',
    admin_id: 1,
    detail: { replyText },
    created_at: new Date().toISOString(),
  });

  io.to(`product:${review.product_id}`).emit('review:replied', review);
  res.json(review);
});

// PATCH /api/admin/reviews/:reviewId
app.patch('/api/admin/reviews/:reviewId', (req, res) => {
  const { reviewId } = req.params;
  const { reviewText } = req.body;

  if (!reviewText || reviewText.trim().length < 10) {
    return res.status(400).json({ error: 'Review text must be at least 10 characters.' });
  }

  const review = reviews.find((r) => String(r.id) === String(reviewId));
  if (!review) return res.status(404).json({ error: 'Review not found' });

  if (!review.original_text) {
    review.original_text = review.review_text;
  }
  review.review_text = reviewText.trim();
  review.is_edited_by_admin = true;
  review.updated_at = new Date().toISOString();

  moderationLogs.push({
    id: moderationLogs.length + 1,
    review_id: review.id,
    order_id: review.order_id,
    action: 'edit',
    admin_id: 1,
    detail: { after: reviewText },
    created_at: new Date().toISOString(),
  });

  io.to(`product:${review.product_id}`).emit('review:updated', review);
  res.json(review);
});

// DELETE /api/admin/reviews/:reviewId
app.delete('/api/admin/reviews/:reviewId', (req, res) => {
  const { reviewId } = req.params;
  const index = reviews.findIndex((r) => String(r.id) === String(reviewId));
  if (index === -1) return res.status(404).json({ error: 'Review not found' });

  const review = reviews[index];
  moderationLogs.push({
    id: moderationLogs.length + 1,
    review_id: review.id,
    order_id: review.order_id,
    action: 'delete',
    admin_id: 1,
    detail: { deletedText: review.review_text },
    created_at: new Date().toISOString(),
  });

  reviews.splice(index, 1);
  io.to(`product:${review.product_id}`).emit('review:deleted', { id: Number(reviewId) });
  res.status(204).send();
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
