const mongoose = require('mongoose');

const paymentSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    orderId: { type: String, required: true, index: true },
    paymentId: { type: String, required: true, maxlength: 120 },
    amount: { type: Number, required: true, min: 0 },
    currency: { type: String, default: 'INR', enum: ['INR'] },
    plan: { type: String, enum: ['pro'], default: 'pro' },
    status: { type: String, enum: ['created', 'paid', 'failed', 'refunded'], default: 'paid' },
    mode: { type: String, enum: ['live', 'mock'], required: true },
    source: { type: String, default: 'payment', maxlength: 40 },
    raw: { type: mongoose.Schema.Types.Mixed, default: null },
    paidAt: { type: Date, default: null },
    failedAt: { type: Date, default: null },
    refundedAt: { type: Date, default: null },
  },
  { timestamps: true }
);

paymentSchema.index({ paymentId: 1 }, { unique: true });
paymentSchema.index({ orderId: 1, createdAt: -1 });
paymentSchema.index({ userId: 1, status: 1, createdAt: -1 });

module.exports = mongoose.model('Payment', paymentSchema);
